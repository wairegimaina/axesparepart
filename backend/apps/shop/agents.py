"""
Field agents.

The day
1. Shop staff give an agent a load of stock. It leaves the shop's stock ("Given to agent").
   More can be added during the day.
2. The agent sells from the phone app, online or offline. Each sale says which load it came
   from, so it doesn't touch the shop's stock again. Sales sent twice (a retry after a weak
   signal) are saved once, by the phone's own id for the sale.
3. At the end of the day the agent reports what's left and the cash they have.
4. Shop staff check the agent in: count what came back (it goes back on the shelf) and the cash.
   Anything not sold and not returned is a shortage; less cash than the cash sales is a cash
   shortage. Either one flags the load. Commission is worked out then, on what was sold.

Rules
- Agents sell at the price the stock went out at. Only agents allowed to give discounts can
  sell for less, and never more than their maximum discount.
- Agents take full payment (cash, M-Pesa or bank). No credit.
"""

import re
from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from django.db import IntegrityError, transaction
from django.db.models import Sum
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import ValidationError

from apps.accounts.models import User

from . import sales, services
from .models import (
    AgentLoad, AgentLoadLine, AgentPayout, DocumentCounter, ShopAgent, ShopItem, ShopReceiptAllocation, ShopSale,
    ShopSaleLine, ShopSettings, ShopStockMovement,
)
from .sales import CENT, ZERO, _money

R = ShopStockMovement.Reason
OPEN = (AgentLoad.Status.OUT, AgentLoad.Status.SUBMITTED)
TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{20,32}$")
REF_RE = re.compile(r"^[A-Za-z0-9-]{8,40}$")


def _int(v, field, minimum=0) -> int:
    try:
        n = int(v)
    except (TypeError, ValueError):
        raise ValidationError({field: "Must be a whole number."})
    if n < minimum:
        raise ValidationError({field: f"Must be at least {minimum}."})
    return n


# ---------- agents ----------

@transaction.atomic
def create_agent(*, by, email, full_name, phone="", password, commission_rate=None, can_discount=False,
                 max_discount_percent=0, notes="") -> ShopAgent:
    email = (email or "").strip().lower()
    if not email or "@" not in email:
        raise ValidationError({"email": "Enter the agent's email (they sign in with it)."})
    if not (full_name or "").strip():
        raise ValidationError({"full_name": "Enter the agent's name."})
    if User.objects.filter(email__iexact=email).exists():
        raise ValidationError({"email": "This email already has an account on the site. Use another one."})
    if len(password or "") < 8:
        raise ValidationError({"password": "At least 8 characters."})
    user = User.objects.create_user(email=email, password=password, full_name=full_name.strip()[:150],
                                    phone=(phone or "").strip()[:20], role=User.Role.AGENT)
    return ShopAgent.objects.create(
        user=user, commission_rate=own_rate(commission_rate), can_discount=bool(can_discount),
        max_discount_percent=_pct(max_discount_percent, "max_discount_percent"), notes=notes or "", created_by=by,
    )


def own_rate(v) -> Decimal | None:
    """An agent's own commission %, or None (empty) to follow the main Settings."""
    return None if v in (None, "") else _pct(v, "commission_rate")


def _pct(v, field) -> Decimal:
    d = _money(v, field)
    if d > 100:
        raise ValidationError({field: "Can't be more than 100%."})
    return d


def commission_owed(agent: ShopAgent) -> Decimal:
    earned = agent.loads.filter(status=AgentLoad.Status.CLOSED).aggregate(s=Sum("commission"))["s"] or ZERO
    paid = agent.payouts.filter(voided_at__isnull=True).aggregate(s=Sum("amount"))["s"] or ZERO
    return earned - paid


@transaction.atomic
def pay_commission(*, by, agent: ShopAgent, amount, method, reference="", note="") -> AgentPayout:
    list(ShopAgent.objects.select_for_update().filter(pk=agent.pk))
    amount = _money(amount, "amount")
    if amount <= 0:
        raise ValidationError({"amount": "Enter the amount paid."})
    if method not in dict(AgentPayout._meta.get_field("method").choices):
        raise ValidationError({"method": "Choose how you paid."})
    if method == "mpesa" and not (reference or "").strip():
        raise ValidationError({"reference": "Enter the M-Pesa code."})
    owed = commission_owed(agent)
    if amount > owed:
        raise ValidationError({"amount": f"Only KES {owed:,.2f} commission is owed." if owed > 0 else "No commission is owed."})
    return AgentPayout.objects.create(number=DocumentCounter.next("COM"), agent=agent, amount=amount, method=method,
                                      reference=(reference or "").strip()[:80], note=(note or "")[:255], paid_by=by)


# ---------- loads ----------

def _parse_load_lines(raw) -> dict[int, int]:
    if not raw:
        raise ValidationError({"lines": "Add the parts the agent is taking."})
    want = defaultdict(int)
    for n, r in enumerate(raw, start=1):
        if not r.get("item_id"):
            raise ValidationError({"lines": f"Line {n}: choose a part."})
        want[int(r["item_id"])] += _int(r.get("quantity"), "lines", 1)
    return want


def _put_on_load(load: AgentLoad, want: dict[int, int], by):
    items = {i.id: i for i in ShopItem.objects.select_for_update().filter(id__in=want).order_by("id")}
    missing = set(want) - set(items)
    if missing:
        raise ValidationError({"lines": "Some parts no longer exist."})
    short = [f"{items[i].name}: {items[i].quantity} in stock" for i, q in want.items() if items[i].quantity < q]
    if short:
        raise ValidationError({"lines": "Not enough stock. " + "; ".join(short)})
    for item_id, qty in want.items():
        item = items[item_id]
        line = load.lines.filter(item=item).first()
        if line:
            line.quantity_out += qty
            line.save(update_fields=["quantity_out"])
        else:
            AgentLoadLine.objects.create(load=load, item=item, quantity_out=qty, unit_price=item.selling_price, unit_cost=item.cost_price)
        services.adjust(item, -qty, R.LOADED, by, f"{load.number} {load.agent}"[:255])


@transaction.atomic
def issue_load(*, by, agent: ShopAgent, lines, notes="") -> AgentLoad:
    if not agent.is_active:
        raise ValidationError({"agent": "This agent is switched off."})
    want = _parse_load_lines(lines)
    if agent.loads.filter(status__in=OPEN).exists():
        raise ValidationError({"agent": f"{agent} still has stock out. Add to that load, or check them in first."})
    try:
        with transaction.atomic():
            load = AgentLoad.objects.create(number=DocumentCounter.next("LOAD"), agent=agent, issued_by=by, notes=(notes or "")[:500])
    except IntegrityError:
        raise ValidationError({"agent": f"{agent} still has stock out."})
    _put_on_load(load, want, by)
    return load


@transaction.atomic
def add_to_load(*, by, load: AgentLoad, lines) -> AgentLoad:
    load = AgentLoad.objects.select_for_update().get(pk=load.pk)
    if load.status != AgentLoad.Status.OUT:
        raise ValidationError("Stock can only be added while the agent is out selling.")
    _put_on_load(load, _parse_load_lines(lines), by)
    return load


def sold_per_item(load: AgentLoad) -> dict[int, int]:
    rows = (ShopSaleLine.objects.filter(sale__load=load, sale__status=ShopSale.Status.COMPLETED, item__isnull=False)
            .values("item_id").annotate(q=Sum("quantity")))
    return {r["item_id"]: r["q"] for r in rows}


def money_in(load: AgentLoad) -> dict[str, Decimal]:
    """Money taken on this load's sales, by method (voided payments left out)."""
    out = defaultdict(lambda: ZERO)
    rows = (ShopReceiptAllocation.objects.filter(sale__load=load, sale__status=ShopSale.Status.COMPLETED, receipt__voided_at__isnull=True)
            .values("receipt__method").annotate(s=Sum("amount")))
    for r in rows:
        out[r["receipt__method"]] += r["s"]
    return out


@transaction.atomic
def cancel_load(*, by, load: AgentLoad, reason: str) -> AgentLoad:
    load = AgentLoad.objects.select_for_update().get(pk=load.pk)
    if load.status not in OPEN:
        raise ValidationError("This load is already finished.")
    if load.sales.filter(status=ShopSale.Status.COMPLETED).exists():
        raise ValidationError("The agent has sold from this load. Check them in instead.")
    if not (reason or "").strip():
        raise ValidationError({"reason": "Say why."})
    items = {i.id: i for i in ShopItem.objects.select_for_update().filter(load_lines__load=load).order_by("id")}
    for ln in load.lines.all():
        services.adjust(items[ln.item_id], ln.quantity_out, R.UNLOADED, by, f"{load.number} cancelled")
        ln.quantity_returned = ln.quantity_out
        ln.save(update_fields=["quantity_returned"])
    load.status = AgentLoad.Status.CANCELLED
    load.closed_at = timezone.now()
    load.closed_by = by
    load.check_note = reason.strip()[:500]
    load.save()
    return load


# ---------- selling ----------

@transaction.atomic
def agent_sale(*, agent: ShopAgent, data: dict) -> tuple[ShopSale, bool]:
    """Save a sale from the agent's phone. Returns (sale, created). Sending the same sale again returns it."""
    ref = str(data.get("client_ref") or "")
    if not REF_RE.match(ref):
        raise ValidationError({"client_ref": "Missing sale id from the app."})
    existing = ShopSale.objects.filter(client_ref=ref).first()
    if existing:
        if existing.sold_by_id != agent.user_id:
            raise ValidationError({"client_ref": "Sale id already used."})
        return existing, False

    load = AgentLoad.objects.select_for_update().filter(agent=agent, status=AgentLoad.Status.OUT).first()
    if load is None:
        raise ValidationError("You have no stock out right now. Ask the shop to give you a load.")
    lines_by_item = {ln.item_id: ln for ln in load.lines.select_related("item")}
    raw = data.get("lines") or []
    if not raw:
        raise ValidationError({"lines": "Add at least one part."})
    want = defaultdict(int)
    parsed = []
    for n, r in enumerate(raw, start=1):
        item_id = int(r.get("item_id") or 0)
        ln = lines_by_item.get(item_id)
        if ln is None:
            raise ValidationError({"lines": f"Line {n}: that part isn't in your load."})
        qty = _int(r.get("quantity"), "lines", 1)
        price = _money(r.get("unit_price") if r.get("unit_price") not in (None, "") else ln.unit_price, "lines")
        want[item_id] += qty
        parsed.append((ln, qty, price))
    sold = sold_per_item(load)
    short = [f"{lines_by_item[i].item.name}: {lines_by_item[i].quantity_out - sold.get(i, 0)} left"
             for i, q in want.items() if lines_by_item[i].quantity_out - sold.get(i, 0) < q]
    if short:
        raise ValidationError({"lines": "You don't have that many. " + "; ".join(short)})

    list_total = sum((ln.unit_price * q for ln, q, _ in parsed), ZERO)
    subtotal = sum(((p * q).quantize(CENT) for _, q, p in parsed), ZERO)
    discount = _money(data.get("discount"), "discount")
    if discount > subtotal:
        raise ValidationError({"discount": "The discount is more than the total."})
    total = subtotal - discount
    given = list_total - total
    if given > 0:
        if not agent.can_discount:
            raise ValidationError({"discount": "You can't give discounts. Sell at the price shown, or ask the shop."})
        allowed = (list_total * agent.max_discount_percent / 100).quantize(CENT)
        if given > allowed:
            raise ValidationError({"discount": f"That's more discount than you're allowed ({agent.max_discount_percent:g}%, "
                                               f"KES {allowed:,.0f} on this sale)."})

    pay = data.get("payment") or {}
    method = pay.get("method", "cash")
    if method not in ("cash", "mpesa", "bank"):
        raise ValidationError({"method": "Take cash, M-Pesa or bank."})
    paid = _money(pay.get("amount", total), "amount")
    if paid != total:
        raise ValidationError({"amount": "Agents take full payment."})

    now = timezone.now()
    when = parse_datetime(str(data.get("sold_at") or "")) or now
    if timezone.is_naive(when):
        when = timezone.make_aware(when)
    if when > now + timedelta(minutes=10) or when < load.issued_at - timedelta(minutes=10):
        when = now
    token = str(data.get("token") or "")
    s = ShopSettings.load()
    sale = ShopSale.objects.create(
        number=DocumentCounter.next("INV"), client_ref=ref, load=load,
        customer_name=str(data.get("customer_name") or "").strip()[:150], customer_phone=str(data.get("customer_phone") or "").strip()[:20],
        subtotal=subtotal, discount=discount, total=total, vat_rate=s.vat_rate if s.vat_enabled else ZERO,
        notes=str(data.get("notes") or "")[:500], sold_by=agent.user, sold_at=when,
        cost_total=sum((ln.unit_cost * q for ln, q, _ in parsed), ZERO).quantize(CENT),
        **({"token": token} if TOKEN_RE.match(token) and not ShopSale.objects.filter(token=token).exists() else {}),
    )
    for ln, q, p in parsed:
        ShopSaleLine.objects.create(sale=sale, item=ln.item, description=ln.item.name, part_number=ln.item.part_number,
                                    quantity=q, list_price=ln.unit_price, unit_price=p, unit_cost=ln.unit_cost,
                                    line_total=(p * q).quantize(CENT))
    if total > 0:
        sales.receive(user=agent.user, amount=total, method=method, reference=pay.get("reference", ""),
                      tendered=pay.get("tendered") if method == "cash" else None, sale=sale, received_at=when)
    sale.refresh_from_db()
    return sale, True


@transaction.atomic
def submit_day(*, agent: ShopAgent, returns: dict, cash=None, note="") -> AgentLoad:
    """The agent's end-of-day report: what's left of each part, and the cash in hand."""
    load = AgentLoad.objects.select_for_update().filter(agent=agent, status=AgentLoad.Status.OUT).first()
    if load is None:
        raise ValidationError("You have no stock out.")
    sold = sold_per_item(load)
    for ln in load.lines.select_related("item"):
        left = ln.quantity_out - sold.get(ln.item_id, 0)
        n = _int(returns.get(str(ln.item_id), returns.get(ln.item_id, left)), "returns")
        if n > left:
            raise ValidationError({"returns": f"{ln.item.name}: you can't have more than {left} left."})
        ln.agent_returned = n
        ln.save(update_fields=["agent_returned"])
    load.status = AgentLoad.Status.SUBMITTED
    load.submitted_at = timezone.now()
    load.agent_cash = _money(cash, "cash") if cash not in (None, "") else None
    load.agent_note = (note or "")[:500]
    load.save()
    return load


@transaction.atomic
def check_in(*, by, load: AgentLoad, returned: dict, cash_received, note="") -> AgentLoad:
    """Shop staff count what came back and the cash, and close the load."""
    load = AgentLoad.objects.select_for_update().get(pk=load.pk)
    if load.status not in OPEN:
        raise ValidationError("This load is already checked in.")
    cash = _money(cash_received, "cash_received")
    sold = sold_per_item(load)
    lines = list(load.lines.select_related("item"))
    items = {i.id: i for i in ShopItem.objects.select_for_update().filter(id__in=[ln.item_id for ln in lines]).order_by("id")}
    short_value = ZERO
    for ln in lines:
        s = sold.get(ln.item_id, 0)
        left = ln.quantity_out - s
        back = _int(returned.get(str(ln.item_id), returned.get(ln.item_id)), "returned") if (
            str(ln.item_id) in returned or ln.item_id in returned) else None
        if back is None:
            raise ValidationError({"returned": f"Count {ln.item.name}."})
        if back > left:
            raise ValidationError({"returned": f"{ln.item.name}: only {left} should be left (out {ln.quantity_out}, sold {s})."})
        ln.quantity_sold, ln.quantity_returned, ln.quantity_short = s, back, left - back
        ln.save(update_fields=["quantity_sold", "quantity_returned", "quantity_short"])
        if back:
            services.adjust(items[ln.item_id], back, R.UNLOADED, by, f"{load.number} {load.agent}"[:255])
        short_value += ln.unit_price * ln.quantity_short
    took = money_in(load)
    load.sales_total = load.sales.filter(status=ShopSale.Status.COMPLETED).aggregate(s=Sum("total"))["s"] or ZERO
    load.cash_expected = took.get("cash", ZERO)
    load.cash_received = cash
    load.cash_short = load.cash_expected - cash  # below zero = more cash than expected
    load.stock_short_value = short_value.quantize(CENT)
    load.commission_rate = load.agent.rate
    load.commission = (load.sales_total * load.commission_rate / 100).quantize(CENT)
    load.flagged = load.stock_short_value > 0 or load.cash_short > 0
    load.status = AgentLoad.Status.CLOSED
    load.closed_at = timezone.now()
    load.closed_by = by
    load.check_note = (note or "")[:500]
    load.save()
    return load
