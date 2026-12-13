"""
Shop reports for a date range: sales and profit, money in, expenses, net profit, what's owed
both ways, stock value, and performance by part, agent, staff member and customer.

Notes
- Revenue is what customers were charged (after discounts), on completed sales made in the period.
  A sale-wide discount is shared across its lines by value, so per-part figures add up.
- Cost is what the parts cost when sold (kept on each sale line).
- Returns come off the sale they belong to (its total and, for parts put back on the shelf, its cost),
  so revenue and profit are what was kept. Refunds paid back come off money in, on the day paid.
- Net profit = gross profit - expenses - agent commission - mechanic loyalty paid - agent shortages, plus/minus counter cash
  over/short from the end-of-day cash-ups (all in the period).
"""

from collections import defaultdict
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from django.db.models import Count, F, Max, Q, Sum
from django.utils import timezone

from .models import (
    AgentLoad, CashUp, MechanicPayout, ShopCustomer, ShopExpense, ShopItem, ShopPurchase, ShopReceipt, ShopReturn, ShopReturnLine, ShopSale,
    ShopSaleLine,
)

ZERO = Decimal("0")
CENT = Decimal("0.01")


def _q(v: Decimal) -> str:
    return f"{(v or ZERO).quantize(CENT)}"


def _pct(part: Decimal, whole: Decimal) -> str:
    return f"{(part / whole * 100).quantize(Decimal('0.1'))}" if whole else "0.0"


def bounds(start: date, end: date):
    tz = timezone.get_current_timezone()
    return datetime.combine(start, time.min, tz), datetime.combine(end, time.max, tz)


def build(start: date, end: date) -> dict:
    t0, t1 = bounds(start, end)
    sales = ShopSale.objects.filter(status=ShopSale.Status.COMPLETED, sold_at__range=(t0, t1))
    agg = sales.aggregate(rev=Sum("total"), disc=Sum("discount"), cost=Sum("cost_total"))
    revenue, cost = agg["rev"] or ZERO, agg["cost"] or ZERO
    agent_rev = sales.filter(load__isnull=False).aggregate(s=Sum("total"))["s"] or ZERO
    gross = revenue - cost

    receipts = ShopReceipt.objects.filter(voided_at__isnull=True, received_at__range=(t0, t1))
    money_in = {r["method"]: r["s"] for r in receipts.values("method").annotate(s=Sum("amount"))}
    returns = ShopReturn.objects.filter(returned_at__range=(t0, t1))
    refunds = {r["refund_method"]: r["s"] for r in returns.filter(refund_amount__gt=0).values("refund_method").annotate(s=Sum("refund_amount"))}
    for k, v in refunds.items():
        money_in[k] = money_in.get(k, ZERO) - v
    ret_agg = returns.aggregate(n=Count("id"), v=Sum("value"))

    expenses = ShopExpense.objects.filter(spent_on__range=(start, end))
    exp_by_cat = {r["category"]: r["s"] for r in expenses.values("category").annotate(s=Sum("amount"))}
    exp_total = sum(exp_by_cat.values(), ZERO)

    loads = AgentLoad.objects.filter(status=AgentLoad.Status.CLOSED, closed_at__range=(t0, t1))
    la = loads.aggregate(com=Sum("commission"), stock=Sum("stock_short_value"), cash=Sum("cash_short", filter=Q(cash_short__gt=0)))
    commission, short_stock, short_cash = la["com"] or ZERO, la["stock"] or ZERO, la["cash"] or ZERO
    till = CashUp.objects.filter(day__range=(start, end)).aggregate(s=Sum("difference"))["s"] or ZERO
    loyalty_paid = MechanicPayout.objects.filter(voided_at__isnull=True, paid_at__range=(t0, t1)).aggregate(s=Sum("amount"))["s"] or ZERO
    net = gross - exp_total - commission - loyalty_paid - short_stock - short_cash + till

    # ----- now (not limited to the period) -----
    today = timezone.localdate()
    owing_sales = ShopSale.objects.filter(status=ShopSale.Status.COMPLETED, amount_paid__lt=F("total"))
    customers_owe = owing_sales.aggregate(s=Sum(F("total") - F("amount_paid")))["s"] or ZERO
    customers_overdue = owing_sales.filter(due_date__lt=today).aggregate(s=Sum(F("total") - F("amount_paid")))["s"] or ZERO
    we_owe = ShopPurchase.objects.filter(status=ShopPurchase.Status.COMPLETED, amount_paid__lt=F("total")).aggregate(
        s=Sum(F("total") - F("amount_paid")))["s"] or ZERO
    stocked = ShopItem.objects.filter(Q(quantity__gt=0) | Q(store_quantity__gt=0))
    on_hand = F("quantity") + F("store_quantity")  # shelves and store
    sv = stocked.aggregate(cost=Sum(on_hand * F("cost_price")), retail=Sum(on_hand * F("selling_price")))
    stock_cost, stock_retail = sv["cost"] or ZERO, sv["retail"] or ZERO
    with_agents = AgentLoad.objects.filter(status__in=["out", "submitted"]).count()

    # ----- per day -----
    days = defaultdict(lambda: {"revenue": ZERO, "profit": ZERO, "money_in": ZERO, "expenses": ZERO, "sales": 0})
    for s in sales.only("sold_at", "total", "cost_total"):
        d = days[timezone.localtime(s.sold_at).date()]
        d["revenue"] += s.total
        d["profit"] += s.total - s.cost_total
        d["sales"] += 1
    for r in receipts.only("received_at", "amount"):
        days[timezone.localtime(r.received_at).date()]["money_in"] += r.amount
    for r in returns.filter(refund_amount__gt=0).only("returned_at", "refund_amount"):
        days[timezone.localtime(r.returned_at).date()]["money_in"] -= r.refund_amount
    for e in expenses.only("spent_on", "amount"):
        days[e.spent_on]["expenses"] += e.amount
    daily = []
    d = start
    while d <= end and len(daily) < 400:
        row = days.get(d)
        daily.append({"date": d.isoformat(), "sales": row["sales"] if row else 0,
                      **{k: _q(row[k] if row else ZERO) for k in ("revenue", "profit", "money_in", "expenses")}})
        d += timedelta(days=1)

    # ----- per part -----
    parts = defaultdict(lambda: {"qty": 0, "revenue": ZERO, "cost": ZERO})
    lines = ShopSaleLine.objects.filter(sale__in=sales).select_related("sale").only(
        "item_id", "quantity", "returned_quantity", "unit_price", "unit_cost", "description", "sale__discount", "sale__subtotal")
    restocked = dict(ShopReturnLine.objects.filter(sale_line__sale__in=sales, restock=True)
                     .values_list("sale_line").annotate(q=Sum("quantity")))
    for ln in lines:
        kept = ln.quantity - ln.returned_quantity
        share = (1 - ln.sale.discount / ln.sale.subtotal) if ln.sale.subtotal else Decimal(1)
        p = parts[ln.item_id]
        p["qty"] += kept
        p["revenue"] += ln.unit_price * kept * share
        p["cost"] += ln.unit_cost * (ln.quantity - restocked.get(ln.id, 0))  # damaged returns stay a cost
    items = {i.id: i for i in ShopItem.objects.filter(id__in=[k for k in parts if k])}
    part_rows = []
    for item_id, p in parts.items():
        i = items.get(item_id)
        if not p["qty"] and not p["cost"]:
            continue  # everything came back
        part_rows.append({
            "item_id": item_id, "code": i.code if i else "", "name": i.name if i else "Not from stock (services, sourced parts)",
            "part_number": i.part_number if i else "", "quantity": p["qty"], "revenue": _q(p["revenue"]), "cost": _q(p["cost"]),
            "profit": _q(p["revenue"] - p["cost"]), "margin": _pct(p["revenue"] - p["cost"], p["revenue"]),
            "in_stock": i.quantity if i else None,
        })
    part_rows.sort(key=lambda r: -Decimal(r["revenue"]))

    sold_ids = set(parts)
    last_sold = dict(ShopSaleLine.objects.filter(sale__status=ShopSale.Status.COMPLETED, item__isnull=False)
                     .values_list("item_id").annotate(m=Max("sale__sold_at")))
    slow = [{"item_id": i.id, "code": i.code, "name": i.name, "quantity": i.quantity + i.store_quantity, "value": _q((i.quantity + i.store_quantity) * i.cost_price),
             "last_sold": last_sold.get(i.id)} for i in stocked.exclude(id__in=sold_ids).filter(is_active=True)]
    slow.sort(key=lambda r: -Decimal(r["value"]))

    # ----- agents -----
    agent_rows = defaultdict(lambda: {"sales": 0, "revenue": ZERO, "discounts": ZERO, "commission": ZERO, "days": 0,
                                      "short_days": 0, "stock_short": ZERO, "cash_short": ZERO, "name": ""})
    for s in sales.filter(load__isnull=False).select_related("load__agent__user").prefetch_related("lines"):
        a = agent_rows[s.load.agent_id]
        a["name"] = s.load.agent.name
        a["sales"] += 1
        a["revenue"] += s.total
        a["discounts"] += s.discount + sum(((ln.list_price - ln.unit_price) * ln.quantity for ln in s.lines.all()), ZERO)
    for ld in loads.select_related("agent__user"):
        a = agent_rows[ld.agent_id]
        a["name"] = ld.agent.name
        a["days"] += 1
        a["commission"] += ld.commission
        a["stock_short"] += ld.stock_short_value
        a["cash_short"] += max(ld.cash_short, ZERO)
        a["short_days"] += int(ld.flagged)
    agents = sorted(({"agent_id": k, **{kk: (_q(v) if isinstance(v, Decimal) else v) for kk, v in r.items()}}
                     for k, r in agent_rows.items()), key=lambda r: -Decimal(r["revenue"]))

    # ----- staff (counter sales) -----
    staff = [{"user_id": r["sold_by"], "name": r["sold_by__full_name"] or "—", "sales": r["n"], "revenue": _q(r["rev"]),
              "discounts": _q(r["disc"])}
             for r in sales.filter(load__isnull=True).values("sold_by", "sold_by__full_name")
             .annotate(n=Count("id"), rev=Sum("total"), disc=Sum("discount")).order_by("-rev")]

    # ----- customers -----
    cust = (sales.filter(customer__isnull=False).values("customer").annotate(n=Count("id"), rev=Sum("total")).order_by("-rev")[:25])
    cmap = {c.id: c for c in ShopCustomer.objects.filter(id__in=[r["customer"] for r in cust])}
    balances = dict(ShopSale.objects.filter(status=ShopSale.Status.COMPLETED, customer_id__in=cmap)
                    .values_list("customer").annotate(b=Sum(F("total") - F("amount_paid"))))
    customers = [{"customer_id": r["customer"], "name": str(cmap[r["customer"]]), "sales": r["n"], "revenue": _q(r["rev"]),
                  "owes": _q(balances.get(r["customer"], ZERO))} for r in cust]

    labels = dict(ShopExpense.Category.choices)
    return {
        "from": start.isoformat(), "to": end.isoformat(),
        "summary": {
            "sales_count": sales.count(), "revenue": _q(revenue), "discounts": _q(agg["disc"]), "cost": _q(cost),
            "gross_profit": _q(gross), "margin": _pct(gross, revenue), "agent_revenue": _q(agent_rev), "shop_revenue": _q(revenue - agent_rev),
            "expenses": _q(exp_total), "commission": _q(commission), "loyalty_paid": _q(loyalty_paid), "shortages": _q(short_stock + short_cash),
            "till_difference": _q(till), "returns_count": ret_agg["n"], "returns_value": _q(ret_agg["v"]),
            "refunds": _q(sum(refunds.values(), ZERO)), "net_profit": _q(net),
        },
        "money_in": {"by_method": {k: _q(v) for k, v in money_in.items()}, "total": _q(sum(money_in.values(), ZERO))},
        "expenses": [{"category": k, "label": labels.get(k, k), "amount": _q(v)} for k, v in sorted(exp_by_cat.items(), key=lambda kv: -kv[1])],
        "now": {
            "customers_owe": _q(customers_owe), "customers_overdue": _q(customers_overdue), "we_owe_suppliers": _q(we_owe),
            "stock_value_cost": _q(stock_cost), "stock_value_retail": _q(stock_retail), "unpaid_stock": _q(min(we_owe, stock_cost)),
            "parts_in_stock": stocked.count(), "low_stock": ShopItem.objects.filter(is_active=True, reorder_level__gt=0, quantity__lte=F("reorder_level")).count(),
            "agents_out": with_agents,
        },
        "daily": daily, "parts": part_rows, "slow": slow[:100], "agents": agents, "staff": staff, "customers": customers,
    }


def to_excel(r: dict) -> bytes:
    from io import BytesIO

    from openpyxl import Workbook
    from openpyxl.styles import Font

    wb = Workbook()
    bold = Font(bold=True)

    def sheet(title, header, rows, first=False):
        ws = wb.active if first else wb.create_sheet()
        ws.title = title
        ws.append(header)
        for c in ws[1]:
            c.font = bold
        for row in rows:
            ws.append([float(v) if isinstance(v, str) and _num(v) else v for v in row])
        for col in ws.columns:
            ws.column_dimensions[col[0].column_letter].width = max(12, min(45, max(len(str(c.value or "")) for c in col) + 2))
        return ws

    s, n = r["summary"], r["now"]
    sheet("Summary", [f"{r['from']} to {r['to']}", "KES"], [
        ["Sales (number)", s["sales_count"]], ["Revenue", s["revenue"]], ["  of which by agents", s["agent_revenue"]],
        ["Discounts given", s["discounts"]], ["Cost of parts sold", s["cost"]], ["Gross profit", s["gross_profit"]],
        ["Gross margin %", s["margin"]], ["Expenses", s["expenses"]], ["Agent commission", s["commission"]], ["Mechanic loyalty paid", s["loyalty_paid"]],
        ["Agent shortages", s["shortages"]], ["Counter cash over (+) / short (-)", s["till_difference"]],
        ["Net profit", s["net_profit"]], [], ["Returns (number)", s["returns_count"]], ["Returns value", s["returns_value"]],
        ["Refunds paid back", s["refunds"]], [],
        ["Money in (after refunds)", r["money_in"]["total"]], *[[f"  {k}", v] for k, v in r["money_in"]["by_method"].items()], [],
        ["Customers owe (now)", n["customers_owe"]], ["  overdue", n["customers_overdue"]], ["We owe suppliers (now)", n["we_owe_suppliers"]],
        ["Stock value at cost (now)", n["stock_value_cost"]], ["Stock value at selling price (now)", n["stock_value_retail"]],
        ["Stock not yet paid for (now)", n["unpaid_stock"]],
    ], first=True)
    sheet("Daily", ["Date", "Sales", "Revenue", "Profit", "Money in", "Expenses"],
          [[d["date"], d["sales"], d["revenue"], d["profit"], d["money_in"], d["expenses"]] for d in r["daily"]])
    sheet("Parts", ["Code", "Part", "Part number", "Qty sold", "Revenue", "Cost", "Profit", "Margin %", "In stock"],
          [[p["code"], p["name"], p["part_number"], p["quantity"], p["revenue"], p["cost"], p["profit"], p["margin"], p["in_stock"]] for p in r["parts"]])
    sheet("Not selling", ["Code", "Part", "In stock", "Value at cost", "Last sold"],
          [[p["code"], p["name"], p["quantity"], p["value"], timezone.localtime(p["last_sold"]).date().isoformat() if p["last_sold"] else "never"] for p in r["slow"]])
    sheet("Agents", ["Agent", "Sales", "Revenue", "Discounts", "Days checked in", "Commission", "Short days", "Stock short", "Cash short"],
          [[a["name"], a["sales"], a["revenue"], a["discounts"], a["days"], a["commission"], a["short_days"], a["stock_short"], a["cash_short"]] for a in r["agents"]])
    sheet("Staff", ["Staff", "Sales", "Revenue", "Discounts"], [[x["name"], x["sales"], x["revenue"], x["discounts"]] for x in r["staff"]])
    sheet("Customers", ["Customer", "Sales", "Revenue", "Owes now"], [[c["name"], c["sales"], c["revenue"], c["owes"]] for c in r["customers"]])
    sheet("Expenses", ["Category", "Amount"], [[e["label"], e["amount"]] for e in r["expenses"]])
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _num(v: str) -> bool:
    try:
        Decimal(v)
        return True
    except Exception:
        return False
