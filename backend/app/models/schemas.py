from __future__ import annotations
from enum import Enum
from typing import Literal, get_args
from pydantic import BaseModel, Field, field_validator, model_validator
import uuid


class ContractModel(BaseModel):
    @field_validator('strike', 'strike_ce', 'strike_pe', mode='before', check_fields=False)
    @classmethod
    def normalize_contract_strike(cls, value, info):
        annotation = cls.model_fields[info.field_name].annotation
        if annotation is str or str in get_args(annotation):
            return value
        from app.services.instrument_identity import strike_number
        return strike_number(value)


class TradeSide(str, Enum):
    BUY = "BUY"
    SELL = "SELL"


class SimulationState(str, Enum):
    IDLE = "idle"
    RUNNING = "running"
    PAUSED = "paused"
    ENDED = "ended"


class PracticeStart(ContractModel):
    """Strategy Practice: this replay session practises a Deep Dive strategy on the request's symbol and date."""
    category: str = Field(max_length=60)
    strategy: str = Field(max_length=60)
    start_offset_min: int = Field(default=0, ge=0, le=120)  # minutes before the first recorded Entry the replay starts


class PracticeInfo(ContractModel):
    """What a response tells the client about a practice session: never the setup's side or marks."""
    category: str
    strategy: str


class SimulationStartRequest(ContractModel):
    symbol: str = "NIFTY"
    date: str
    start_time: str = "09:15:00"
    speed: float = Field(default=1.0, ge=0.05, le=100.0)
    instrument_type: str = "equity"   # "equity" or "options"
    strike: int | float | None = None          # ATM/reference strike; required when instrument_type="options"
    expiry: str | None = None          # YYYY-MM-DD; required when instrument_type="options"
    right: str | None = None           # "CE" or "PE"; required when instrument_type="options"
    strike_ce: int | float | None = None       # CE streaming strike (defaults to strike when omitted)
    strike_pe: int | float | None = None       # PE streaming strike (defaults to strike when omitted)
    brokerage_per_order: float = 1.0   # flat brokerage deducted per trade (user-configurable)
    strategy_interval_secs: int = 180  # candle interval for all strategies (180=3min, 300=5min)
    session_type: str = "sim"          # "sim" (historical replay), "paper" (live data), "real" (Kotak live orders), or "stepwise"
    stepwise: bool = False             # stepwise mode: advance one bar per Next Bar press (only valid for session_type="stepwise")
    execution_broker: Literal["kotak", "kite"] | None = None
    allocation_pct: float = Field(default=1, gt=0, le=1, allow_inf_nan=False)
    override: bool = False             # if true, delete previous session data for same (symbol, date, type) before starting
    group_id: str | None = None
    session_alias: str | None = Field(default=None, max_length=40)
    practice: PracticeStart | None = None  # only with session_type="sim" (replay) or "stepwise"


class SimulationStartResponse(ContractModel):
    real_closing: bool = False
    trading_style: str = "intraday"
    portfolio_id: str | None = None
    execution_broker: str | None = None
    broker_account_id: str | None = None
    session_id: str
    symbol: str
    date: str
    start_time: str
    speed: float
    session_capital: float = 0.0
    instrument_type: str = "equity"
    strike: int | float | None = None
    expiry: str | None = None
    right: str | None = None
    strike_ce: int | float | None = None
    strike_pe: int | float | None = None
    brokerage_per_order: float = 1.0
    session_type: str = "sim"
    state: SimulationState | None = None
    stepwise: bool = False
    total_bars: int | None = None
    group_id: str | None = None
    clock_family: Literal["sim", "stepwise", "live"] | None = None
    group_state: Literal["running", "paused", "ended"] | None = None
    group_current_time: str | None = None
    session_alias: str | None = None
    wallet_ledger_id: str = ""
    lot_size: int = 1
    practice: PracticeInfo | None = None


class SessionGroupMember(ContractModel):
    session_id: str
    symbol: str
    session_type: str
    instrument_type: str
    session_alias: str | None = None
    state: SimulationState | None = None


class SessionGroupResponse(ContractModel):
    group_id: str
    date: str
    clock_family: Literal["sim", "stepwise", "live"]
    state: Literal["running", "paused", "ended"]
    speed: float
    current_time: str | None = None
    strategy_interval_secs: int | None = None
    members: list[SessionGroupMember] = []


class RenameSessionGroupMemberRequest(ContractModel):
    session_alias: str | None = Field(default=None, max_length=40)


class SimulationControlRequest(ContractModel):
    session_id: str


class SimulationStatusResponse(ContractModel):
    session_id: str
    state: SimulationState
    current_time: str | None
    speed: float
    symbol: str
    date: str


class BrokerIdentity(ContractModel):
    trading_style: Literal["intraday", "swing"] = "intraday"
    portfolio_id: str | None = None
    execution_broker: str | None = None
    broker_order_id: str | None = None
    broker_account_id: str | None = None
    kotak_order_id: str | None = None

    @model_validator(mode="after")
    def normalize_broker_identity(self):
        if self.kotak_order_id:
            self.execution_broker = self.execution_broker or "kotak"
            self.broker_order_id = self.broker_order_id or self.kotak_order_id
        if self.execution_broker in ("KotakNeo", "kotak"):
            self.execution_broker = "kotak"
            self.kotak_order_id = self.broker_order_id
        elif self.execution_broker in ("Kite", "kite"):
            self.execution_broker = "kite"
            self.kotak_order_id = None
        return self

    def __setattr__(self, key, value):
        super().__setattr__(key, value)
        if key == "broker_order_id" and getattr(self, "execution_broker", None) in (None, "kotak", "KotakNeo"):
            super().__setattr__("kotak_order_id", value)
        elif key == "kotak_order_id" and getattr(self, "execution_broker", None) in (None, "kotak", "KotakNeo"):
            super().__setattr__("broker_order_id", value)
        elif key == "execution_broker" and value in ("kite", "Kite"):
            super().__setattr__("kotak_order_id", None)


class Trade(BrokerIdentity):
    execution_sort_time: int | None = None
    analytics: dict | None = None
    trade_id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    user_id: str
    symbol: str
    side: TradeSide
    quantity: int
    price: float
    timestamp: int
    session_id: str
    instrument_type: str = "equity"
    strike: int | float | None = None
    expiry: str | None = None
    right: str | None = None
    commission: float = 0.0  # computed at record time: exchange charges + brokerage
    session_type: str = "sim"  # "sim" or "paper" — inherited from parent session
    source: str | None = None  # e.g. "desktop_stepwise" for desktop-originated practice trades
    kotak_order_id: str | None = None
    broker_account_id: str | None = None
    broker_exchange: str | None = None
    broker_execution_ids: list[str] = Field(default_factory=list)
    underlying_price: float | None = None  # snapshotted underlying price at fill time


class Position(ContractModel):
    symbol: str
    quantity: int
    avg_entry_price: float
    side: Literal["LONG", "SHORT", "FLAT"]
    entry_commission: float = 0.0  # sum of commissions for the open lots (FIFO-apportioned)


class TradeRequest(ContractModel):
    session_id: str
    right: str | None = None  # "CE" or "PE" for options sessions; None for equity
    funds_ratio_pct: float | None = None  # 0.0–1.0; when provided, overrides default lot-size quantity


class OHLCCandle(ContractModel):
    time: int
    open: float
    high: float
    low: float
    close: float
    volume: int | None = None  # traded quantity in the bar; None when the symbol has none (indices)


class HistoricalDataResponse(ContractModel):
    symbol: str
    dates: list[str]
    candles: list[OHLCCandle]


class TickEvent(ContractModel):
    type: Literal["tick"] = "tick"
    time: int
    open: float
    high: float
    low: float
    close: float
    right: str | None = None  # "CE" or "PE" for options ticks; None for equity


class SessionEvent(ContractModel):
    type: str
    session_id: str | None = None
    trading_date: str | None = None
    start_time: str | None = None


class SymbolInfo(ContractModel):
    symbol: str
    display_name: str
    nse_symbol: str | None = None
    chart_type: str = "equity"
    option_eligible: bool = True
    strike_interval: float | None = None


class SymbolsResponse(ContractModel):
    symbols: list[SymbolInfo]


class AvailableDatesResponse(ContractModel):
    symbol: str
    dates: list[str]


class PreSessionDataResponse(ContractModel):
    symbol: str
    date: str
    start_time: str
    candles: list[OHLCCandle]


class OrderStatus(str, Enum):
    PENDING = "PENDING"
    FILLED = "FILLED"
    CANCELLED = "CANCELLED"


class OrderType(str, Enum):
    TARGET = "TARGET"    # stop-limit: trigger then fill; limit auto-set at 1% from trigger
    LIMIT = "LIMIT"      # plain limit: fill when price reaches the limit price directly
    STOPLOSS = "STOPLOSS"  # stoploss exit: same trigger logic as TARGET, no wallet effect


class Order(BrokerIdentity):
    analytics: dict | None = None
    order_id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    session_id: str
    user_id: str
    symbol: str
    side: TradeSide
    order_type: OrderType = OrderType.TARGET
    quantity: int
    trigger_price: float
    limit_price: float
    status: OrderStatus = OrderStatus.PENDING
    created_at: int  # Unix timestamp
    filled_at: int | None = None
    filled_price: float | None = None
    reserved_amount: float = 0.0  # wallet amount debited on BUY placement; 0 for SELL
    reservation_revision: int = 0
    stop_triggered_at: int | None = None
    swing_attempts: list[dict] = Field(default_factory=list)
    swing_reconcile_pending: bool = False
    swing_reconcile_reason: str | None = None
    reservation_margin_rate: float = 1.0  # multiplier used to compute reserved_amount
    wallet_ledger_id: str | None = None   # ledger debited for reserved_amount, if ledger-scoped
    wallet_ledger_kind: str | None = None
    is_stoploss: bool = False      # SL orders skip all wallet debit/credit
    is_autostop: bool = False      # internal provenance for AutoStop entry fills
    right: str | None = None       # "CE" or "PE" for options orders; None for equity
    strike: int | float | None = None      # options strike price; None for equity
    expiry: str | None = None      # options expiry; None for equity
    exit_allocation_id: str | None = None
    exit_position_side: str | None = None
    exit_allocation_role: str | None = None
    source: str | None = None      # e.g. "desktop_stepwise"
    kotak_order_id: str | None = None  # set for real-session orders placed on Kotak
    execution_role: Literal["entry", "exit"] | None = None
    broker_product: str | None = None
    broker_exchange: str | None = None
    broker_filled_quantity: int = 0
    broker_filled_value: float = 0.0
    kotak_fill_confirmed: bool = False  # True once Kotak WebSocket or reconcile records the fill
    cancellation_status: str | None = None
    cancellation_reason: str | None = None
    cancelled_at: float | None = None
    cancel_request_id: str | None = None
    cancel_initiator: str | None = None
    cancel_purpose: str | None = None
    recovery_operation_id: str | None = None
    recovery_parent_order_id: str | None = None
    recovery_state: str | None = None
    broker_submission_at: int | None = None  # Actual UTC milliseconds; intention time is separate.
    broker_conversion: dict | None = None
    split_operation: dict | None = None
    recovery_attempt: int = 0
    entry_sl_price: float | None = None  # auto-stoploss price set at entry time
    group_id: str | None = None          # links entry order with its auto-placed SL order
    protection_group: str | None = None  # durable Kotak entry allocation across splits/conversions
    protection_suppressed_quantity: int = 0
    protection_allocations: dict[str, int] | None = None
    # The authoritative quote used to create a chart-originated order.  These
    # fields are intentionally optional so persisted and non-desktop orders
    # remain backwards compatible.
    execution_gap_pct: float | None = None
    market_order: bool = False
    quote_price: float | None = None
    quote_timestamp: int | None = None
    quote_source: str | None = None

    @field_validator('broker_conversion', mode='before')
    @classmethod
    def normalize_conversion_clock(cls, value):
        if isinstance(value, dict) and value.get('updated_at') is not None:
            return {**value, 'updated_at': float(value['updated_at'])}
        return value


class SplitOrderRequest(ContractModel):
    operation_id: str = Field(min_length=1, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")


class PlaceOrderRequest(ContractModel):
    market_order: bool = False  # LIMIT used as market-style execution; price resolved server-side
    execute_immediately: bool = False
    session_id: str
    side: TradeSide
    order_type: OrderType = OrderType.TARGET
    trigger_price: float | None = None   # required for TARGET / STOPLOSS
    limit_price: float | None = None     # required for LIMIT; auto-computed for TARGET
    quantity: int | None = None          # required when funds_ratio_pct is None
    funds_ratio_pct: float | None = None  # 0–1 fraction; backend computes quantity
    target_profit_pct: float | None = Field(default=None, gt=0, le=100, allow_inf_nan=False)
    sizing_target_price: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    risk_pct: float | None = None        # percentage points; 2 means 2% of session capital
    risk_ratio_pct: float | None = None  # legacy 0–1 fraction; use risk_pct for new callers
    is_stoploss: bool = False
    right: str | None = None             # "CE" or "PE" for options orders; None for equity
    strike: int | float | None = None            # options strike; populated server-side from session when omitted
    expiry: str | None = None            # options expiry; populated server-side from session when omitted
    target_deviation_pct: float = 0.01   # deviation used to compute limit from trigger for TARGET orders
    entry_sl_price: float | None = None  # optional auto-stoploss placed on entry fill
    group_id: str | None = None          # shared UUID linking entry + auto-SL order
    quote_price: float | None = None
    quote_timestamp: int | None = None
    quote_source: str | None = None


class UpdateOrderRequest(ContractModel):
    trigger_price: float | None = None    # new trigger price (TARGET / STOPLOSS)
    limit_price: float | None = None      # new limit price (LIMIT orders)
    quantity: int | None = Field(default=None, ge=1)  # new quantity for pending STOPLOSS orders
    target_deviation_pct: float = 0.01   # deviation for recomputing TARGET limit from new trigger


class ConvertOrderRequest(ContractModel):
    session_id: str
    new_order_type: OrderType            # TARGET, LIMIT, or STOPLOSS
    price: float | None = None          # optional: use this price instead of existing order price


class UpdatePaneStrikeRequest(ContractModel):
    right: str   # "CE" or "PE"
    strike: int | float


class ReselectStrikeRequest(ContractModel):
    """Re-pick one side's strike using the rule chosen at session start."""
    right: Literal["CE", "PE"]
    mode: Literal["otm", "max_price"]
    otm_offset: int = Field(default=0, ge=-50, le=50)  # strikes from ATM; negative = ITM (otm mode)
    max_price: float | None = Field(default=None, gt=0)  # premium cap (max_price mode)


class OrderFilledEvent(ContractModel):
    type: Literal["order_filled"] = "order_filled"
    order_id: str
    side: str
    quantity: int
    trigger_price: float
    filled_price: float
    filled_at: int


class PriceAtResponse(ContractModel):
    symbol: str
    date: str
    time: str
    price: float


class ExpiryResponse(ContractModel):
    symbol: str
    date: str
    expiry: str


class WalletResponse(ContractModel):
    ledger_kind: str | None = None
    reset_allowed: bool | None = None
    reset_reason: str | None = None
    display_balance: float | None = None
    broker_funds_updated_at: int | None = None
    user_id: str
    date: str
    balance: float
    capital_balance: float | None = None
    session_capital: float | None = None
    margin_used: float | None = None
    available_margin: float | None = None
    buying_power: float | None = None
    exposure: float | None = None
    margin_rate: float | None = None


class WalletResetRequest(ContractModel):
    amount: float = 150_000.0


# ── User Settings ─────────────────────────────────────────────────────────────

class UserSettingsResponse(ContractModel):
    website_chart_renderer: Literal["lightweight", "kline"] = "lightweight"
    website_analysis_chart_renderer: Literal["lightweight", "kline"] = "lightweight"
    analysis_label_view: Literal["one_by_one", "all"] = "one_by_one"
    real_execution_broker: Literal["kotak", "kite"] = "kotak"
    brokerage_per_order: float = 1.0
    strategy_interval_secs: Literal[120, 180, 300] = 180
    autostop_trigger_type: Literal["bar", "deviation"] = "bar"
    autostop_deviation_pct: float = 1.0
    breakeven_mode: Literal["shift_sl", "limit_order"] = "shift_sl"
    target_profit_buffer_ticks: int = 3
    aggr_sl_only_in_profit: bool = False
    auto_start_event_snapshots: bool = False
    auto_start_recording: bool = False
    trade_labeling_mode_by_type: dict[str, Literal["off", "popup", "button"]] = Field(default_factory=lambda: {"stepwise": "popup", "sim": "button", "paper": "button", "real": "button"})
    trading_roc_ratio_mode: Literal["normalized", "raw"] = "normalized"
    # Day / Week view and scroll-back on the trading charts (Phase 28 Sprint 12): off, replay + stepwise + paper only, or every session type.
    history_tools_on_trading_charts: Literal["off", "sim", "all"] = "off"
    fine_structure_share_emails: str = ""
    default_sl_pct: float = 0.20
    historical_days: int = 2
    funds_ratio_l_pct: float = 0.03
    funds_ratio_m_pct: float = 0.06
    funds_ratio_h_pct: float = 0.12
    risk_ratio_l_pct: float = 1.0
    risk_ratio_m_pct: float = 2.0
    risk_ratio_h_pct: float = 4.0
    quantity_l: int = 1
    quantity_m: int = 2
    quantity_h: int = 5
    merge_exit_orders_on_consolidate: bool = False
    analysis_price_source: str = "options"
    experimental_patterns_enabled: bool = False
    pattern_share_emails: str = ""
    entry_auto_sl_enabled: bool = True  # retired switch; Kotak real automation uses its own live flag
    entry_auto_sl_delay_sec: int = 3
    kotak_automated_protection_enabled: bool = True
    max_price_mode: str = "otm"          # "otm" | "threshold"
    max_price_threshold_ce: float = 50.0
    max_price_threshold_pe: float = 50.0
    override_session_enabled: bool = False
    desktop_hide_chart_labels: bool = False
    desktop_order_size_mode: Literal["quantity", "funds_ratio", "risk_ratio"] = "quantity"
    desktop_pnl_display_mode: Literal["currency", "percent", "milestones"] = "currency"
    pnl_max_win_pct: float = 10.0
    show_bar_pnl_label: bool = True
    pnl_target_levels: str = ""
    candle_alert_enabled: bool = False
    next_expiry_on_expiry_day: bool = False
    candle_alert_interval_min: int = 3
    candle_alert_seconds_before: int = 15
    desktop_confirm_flatten: bool = True
    context_menu_sl_mode: Literal["longOnly", "both"] = "longOnly"
    target_deviation_pct: float = 0.01
    target_deviation_configured: bool = False
    stoploss_limit_gap_pct: float = 0.015


class UserSettingsUpdateRequest(ContractModel):
    website_chart_renderer: Literal["lightweight", "kline"] | None = None
    website_analysis_chart_renderer: Literal["lightweight", "kline"] | None = None
    analysis_label_view: Literal["one_by_one", "all"] | None = None
    real_execution_broker: Literal["kotak", "kite"] | None = None
    brokerage_per_order: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    strategy_interval_secs: Literal[120, 180, 300] | None = None
    autostop_trigger_type: Literal["bar", "deviation"] | None = None
    autostop_deviation_pct: float | None = Field(default=None, ge=0, le=20, allow_inf_nan=False)
    breakeven_mode: Literal["shift_sl", "limit_order"] | None = None
    target_profit_buffer_ticks: int | None = Field(default=None, ge=1, le=5)
    aggr_sl_only_in_profit: bool | None = None
    auto_start_event_snapshots: bool | None = None
    auto_start_recording: bool | None = None
    trade_labeling_mode_by_type: dict[Literal["stepwise", "sim", "paper", "real"], Literal["off", "popup", "button"]] | None = None
    trading_roc_ratio_mode: Literal["normalized", "raw"] | None = None
    history_tools_on_trading_charts: Literal["off", "sim", "all"] | None = None
    fine_structure_share_emails: str | None = None
    default_sl_pct: float | None = Field(default=None, ge=0.01, le=0.50, allow_inf_nan=False)
    historical_days: int | None = Field(default=None, ge=1, le=5)
    funds_ratio_l_pct: float | None = Field(default=None, ge=0.001, le=1.0)
    funds_ratio_m_pct: float | None = Field(default=None, ge=0.001, le=1.0)
    funds_ratio_h_pct: float | None = Field(default=None, ge=0.001, le=1.0)
    risk_ratio_l_pct: float | None = Field(default=None, gt=0.0, le=100.0)
    risk_ratio_m_pct: float | None = Field(default=None, gt=0.0, le=100.0)
    risk_ratio_h_pct: float | None = Field(default=None, gt=0.0, le=100.0)
    quantity_l: int | None = Field(default=None, ge=1)
    quantity_m: int | None = Field(default=None, ge=1)
    quantity_h: int | None = Field(default=None, ge=1)
    merge_exit_orders_on_consolidate: bool | None = None
    analysis_price_source: Literal["options", "underlying"] | None = None
    experimental_patterns_enabled: bool | None = None
    pattern_share_emails: str | None = None
    entry_auto_sl_enabled: bool | None = None
    entry_auto_sl_delay_sec: int | None = Field(default=None, ge=1, le=30)
    kotak_automated_protection_enabled: bool | None = None
    max_price_mode: Literal["otm", "threshold"] | None = None
    max_price_threshold_ce: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    max_price_threshold_pe: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    override_session_enabled: bool | None = None
    desktop_hide_chart_labels: bool | None = None
    desktop_order_size_mode: Literal["quantity", "funds_ratio", "risk_ratio"] | None = None
    desktop_pnl_display_mode: Literal["currency", "percent", "milestones"] | None = None
    pnl_max_win_pct: float | None = Field(default=None, ge=1.0, le=100.0, allow_inf_nan=False)
    show_bar_pnl_label: bool | None = None
    pnl_target_levels: str | None = None
    candle_alert_enabled: bool | None = None
    next_expiry_on_expiry_day: bool | None = None
    candle_alert_interval_min: Literal[1, 3, 5, 10, 15, 30] | None = None
    candle_alert_seconds_before: int | None = Field(default=None, ge=1, le=600)
    desktop_confirm_flatten: bool | None = None
    context_menu_sl_mode: Literal["longOnly", "both"] | None = None
    target_deviation_pct: float | None = Field(default=None, ge=0.0, le=0.10, allow_inf_nan=False)
    stoploss_limit_gap_pct: float | None = Field(default=None, ge=0.0, le=0.10, allow_inf_nan=False)

    @field_validator("pnl_target_levels")
    @classmethod
    def normalize_pnl_target_levels(cls, value: str | None) -> str | None:
        if value is None:
            return None
        import math
        parts = [p.strip() for p in value.split(",") if p.strip()]
        if len(parts) > 20:
            raise ValueError("At most 20 target P&L levels are allowed")
        numbers: list[str] = []
        for part in parts:
            try:
                number = float(part)
            except ValueError:
                raise ValueError(f"Target P&L level '{part}' is not a number") from None
            if not math.isfinite(number) or abs(number) > 1e9:
                raise ValueError(f"Target P&L level '{part}' is out of range")
            numbers.append(format(number, "g"))
        return ",".join(numbers)

    @model_validator(mode="after")
    def require_alert_before_interval_end(self):
        if self.candle_alert_interval_min is not None and self.candle_alert_seconds_before is not None:
            if self.candle_alert_seconds_before >= self.candle_alert_interval_min * 60:
                raise ValueError("Candle alert seconds must be smaller than the candle interval")
        return self

    @model_validator(mode="after")
    def require_increasing_tiers(self):
        for low, mid, high, label in (
            (self.quantity_l, self.quantity_m, self.quantity_h, "Quantity"),
            (self.funds_ratio_l_pct, self.funds_ratio_m_pct, self.funds_ratio_h_pct, "Capital %"),
            (self.risk_ratio_l_pct, self.risk_ratio_m_pct, self.risk_ratio_h_pct, "Risk %"),
        ):
            if low is not None and mid is not None and high is not None and not (low < mid < high):
                raise ValueError(f"{label} tiers must be strictly increasing: Low < Medium < High")
        return self


# ── Strategies ────────────────────────────────────────────────────────────────

class StrategyType(str, Enum):
    AUTO_STOP = "AutoStop"
    BREAK_EVEN = "BreakEven"
    AGGRESSIVE_STOPLOSS = "AggressiveStoploss"
    TARGET_PROFIT = "TargetProfit"
    LOCK_PROFIT = "LockProfit"
    RISK_FREE_TARGET = "RiskFreeTarget"
    UNDERLYING_TARGET_PROFIT = "UnderlyingTargetProfit"
    UNDERLYING_STOPLOSS = "UnderlyingStoploss"


class StartStrategyRequest(ContractModel):
    strike: int | float | None = None
    expiry: str | None = None
    contract_scope: Literal["exact", "all_right"] = "exact"
    session_id: str
    strategy_type: StrategyType
    right: str | None = None              # "CE" | "PE" | None (equity)
    # Sizing for entry strategies (AutoStop): supply one of these
    quantity: int | None = None
    funds_ratio_pct: float | None = None  # 0.0–1.0 fraction of session capital
    risk_ratio_pct: float | None = None  # 0.0–1.0 fraction; risk-based quantity computation
    # Direction for AutoStop (equity only; options sessions always use BUY)
    direction: str = "BUY"               # "BUY" | "SELL"
    # AutoStop trigger settings
    autostop_order_type: Literal["TARGET", "LIMIT"] = "TARGET"
    autostop_trigger_type: str = "bar"    # "bar" (high/low) | "deviation" (% from close)
    autostop_deviation_pct: float = 1.0   # % deviation from close (only when type=deviation)
    # AggressiveStoploss settings
    only_in_profit: bool = False          # skip SL update when close is at a loss
    # TargetProfit settings
    target_profit_value: float | None = None   # absolute price or % of capital
    target_profit_size: Literal["full", "half", "three_quarter"] = "full"
    target_profit_is_pct: bool = False         # True = % of session capital; False = absolute price
    target_profit_buffer_ticks: int = 3        # ticks past target to trigger (1–5)
    # Breakeven mode
    breakeven_mode: str = "shift_sl"           # "shift_sl" | "limit_order"
    # LockProfit settings
    lock_profit_value: float | None = None     # absolute price or % of session capital
    lock_profit_is_pct: bool = False           # True = % of session capital; False = absolute price
    # RiskFreeTarget settings (Phase 28 Sprint 18): at the target a stoploss goes to breakeven + charges + this many ticks
    risk_free_target_price: float | None = None
    risk_free_buffer_ticks: int = 4
    # Auto-stop loss on entry (for AutoStop strategy)
    entry_sl_price: float | None = None        # if set, auto-places SL when AutoStop fills
    # UnderlyingStoploss settings
    underlying_stoploss_size: Literal["full", "half", "three_quarter"] = "full"
    underlying_sl_price: float | None = None   # underlying price at which to trigger option SL


class UpdateStrategyPriceRequest(ContractModel):
    session_id: str
    price: float


class UpdateTargetProfitRequest(ContractModel):
    session_id: str
    target_profit_value: float = Field(gt=0)
    target_profit_is_pct: bool = True


class UpdateTargetProfitSizeRequest(ContractModel):
    session_id: str
    target_profit_size: Literal["full", "half", "three_quarter"]


class BulkUpdateSLRequest(ContractModel):
    session_id: str
    trigger_price: float
    right: str | None = None   # "CE" | "PE" | None (equity)
    merge: bool = False


class BulkConvertRequest(ContractModel):
    session_id: str
    new_order_type: OrderType   # TARGET, LIMIT, or STOPLOSS
    right: str | None = None   # "CE" | "PE" | None (equity)
    price: float | None = None
    merge: bool = False


class StrategyResponse(ContractModel):
    strategy_id: str
    strategy_type: str
    symbol: str
    right: str | None
    status: str
    triggered: bool = False    # True once LockProfit (or TargetProfit) has fired
    price: float | None = None
    target_profit_value: float | None = None
    target_profit_size: Literal["full", "half", "three_quarter"] = "full"
    target_profit_is_pct: bool = False
    # Optional desktop contract identity. Legacy and website strategies do not
    # carry these fields, but desktop overlays must not conflate CE/PE strikes.
    strike: int | float | None = None
    expiry: str | None = None
    contract_key: str | None = None
    # AutoStop only: older waiting AutoStops on the same contract that this one replaced.
    replaced_strategy_ids: list[str] = []


class CancelAllStrategiesRequest(ContractModel):
    session_id: str


# ── Kotak Neo / Real Trading ──────────────────────────────────────────────────

class KotakLoginRequest(ContractModel):
    totp: str


class KotakStatusResponse(ContractModel):
    authenticated: bool
    broker: str = "KotakNeo"


class KotakFundsResponse(ContractModel):
    balance: float


class WhitelistAddRequest(ContractModel):
    email: str


class WhitelistEntry(ContractModel):
    email: str
    user_id: str | None = None
    added_at: str | None = None


# ── GuardRails ────────────────────────────────────────────────────────────────

class GuardRailSettingsResponse(ContractModel):
    guardrail_block_bars: int = 3
    guardrail_cooldown_block_bars: int = 3
    guardrail_cooldown_losses: int = 3
    guardrail_ban_capital_pct: float = 10.0
    guardrail_ban_loss_trade_pct: float = 60.0
    guardrail_ban_min_trades: int = 5
    guardrail_ban_enabled: bool = False
    guardrail_ban_halfway_alert_enabled: bool = False
    guardrail_maxsize_alert_enabled: bool = False
    high_tier_pnl_threshold_pct: float = 0.0
    guardrail_cooldown_enabled: bool = False
    guardrail_maxsize_enabled: bool = False
    guardrail_maxsize_mode: str = "percentage"
    guardrail_maxsize_pct: float = 20.0
    guardrail_maxsize_value: float = 0.0
    guardrail_maxentry_enabled: bool = False
    guardrail_maxentry_mode: str = "percentage"
    guardrail_maxentry_pct: float = 12.0
    guardrail_maxentry_value: float = 0.0
    guardrail_mingap_enabled: bool = False
    guardrail_mingap_minutes: int = 5
    guardrail_timing_enabled: bool = False
    guardrail_timing_interval_min: int = 3
    guardrail_timing_window_secs: int = 10
    guardrail_timing_exit_edits_enabled: bool = False
    guardrail_averaging_enabled: bool = False       # BAN Averaging starts on for every CE / PE chart of a new session (Phase 28 S38)
    guardrail_averaging_mode: str = "block"         # "block" refuses an add in loss, "cap" trims it to the first entry size
    # Label before restart: starting a new session of a ticked type is refused while an earlier session of that type has an
    # unlabelled closed trade. The *_since stamps (epoch ms) are written by the server when a box is ticked, never by a client.
    guardrail_labels_sim: bool = False
    guardrail_labels_stepwise: bool = False
    guardrail_labels_paper: bool = False
    guardrail_labels_sim_since: int = 0
    guardrail_labels_stepwise_since: int = 0
    guardrail_labels_paper_since: int = 0


class GuardRailSettingsUpdateRequest(ContractModel):
    guardrail_block_bars: int | None = Field(default=None, ge=0, le=20)
    guardrail_cooldown_block_bars: int | None = Field(default=None, ge=1, le=20)
    guardrail_cooldown_losses: int | None = Field(default=None, ge=1, le=20)
    guardrail_ban_capital_pct: float | None = Field(default=None, ge=1.0, le=100.0)
    guardrail_ban_loss_trade_pct: float | None = Field(default=None, ge=1.0, le=100.0)
    guardrail_ban_min_trades: int | None = Field(default=None, ge=1, le=100)
    guardrail_ban_enabled: bool | None = None
    guardrail_ban_halfway_alert_enabled: bool | None = None
    guardrail_maxsize_alert_enabled: bool | None = None
    high_tier_pnl_threshold_pct: float | None = Field(default=None, ge=-100.0, le=100.0)
    guardrail_cooldown_enabled: bool | None = None
    guardrail_maxsize_enabled: bool | None = None
    guardrail_maxsize_mode: str | None = None
    guardrail_maxsize_pct: float | None = Field(default=None, ge=1.0, le=100.0)
    guardrail_maxsize_value: float | None = Field(default=None, ge=0.0)
    guardrail_maxentry_enabled: bool | None = None
    guardrail_maxentry_mode: Literal["percentage", "value"] | None = None
    guardrail_maxentry_pct: float | None = Field(default=None, ge=1.0, le=100.0)
    guardrail_maxentry_value: float | None = Field(default=None, ge=0.0)
    guardrail_mingap_enabled: bool | None = None
    guardrail_mingap_minutes: int | None = Field(default=None, ge=1, le=390)
    guardrail_timing_enabled: bool | None = None
    guardrail_timing_interval_min: Literal[3, 5] | None = None
    guardrail_timing_window_secs: Literal[10, 15, 20, 25, 30] | None = None
    guardrail_timing_exit_edits_enabled: bool | None = None
    guardrail_averaging_enabled: bool | None = None
    guardrail_averaging_mode: Literal["block", "cap"] | None = None
    guardrail_labels_sim: bool | None = None
    guardrail_labels_stepwise: bool | None = None
    guardrail_labels_paper: bool | None = None


class GuardRailStatusResponse(ContractModel):
    block_active: bool
    block_until_bar: int
    ban_active: bool
    cooldown_enabled: bool
    consecutive_losses: int
    settings: GuardRailSettingsResponse
    active: dict[str, bool] = Field(default_factory=dict)  # live on / off of every toggleable guardrail (Phase 28)
    block_rect: dict | None = None                         # the Block Rectangle box, when one was drawn this session
    chart_guardrails: dict = Field(default_factory=dict)   # per-chart guardrails: {"averaging": {"CE": {"mode"}}, ...} (Phase 28 S24+)


class SessionGuardrailToggleRequest(ContractModel):
    session_id: str = ""
    guardrails: dict[str, bool] = Field(min_length=1)


class ChartAveragingRequest(ContractModel):
    session_id: str = ""
    right: Literal["CE", "PE", "UL"]            # the chart: CE, PE or the underlying ("UL")
    enabled: bool
    mode: Literal["block", "cap"] = "block"     # block: no add while in loss; cap: an add in loss is trimmed to the first entry's size


class BarLockRequest(ContractModel):
    session_id: str = ""
    right: Literal["CE", "PE", "UL"]            # the chart to lock: CE, PE or the underlying ("UL"; it holds back every instrument)
    want: Literal["bull", "bear"]               # the bar colour that lifts it
    interval_secs: Literal[180, 300, 900]       # 3, 5 or 15 minutes


class BlockRectRequest(ContractModel):
    session_id: str = ""
    right: Literal["CE", "PE"] | None = None   # None = the underlying chart
    strike: float | None = None
    expiry: str | None = None
    price_min: float = Field(gt=0)
    price_max: float = Field(gt=0)
    interval_secs: int = Field(ge=60, le=3600)


class TriggerBlockRequest(ContractModel):
    session_id: str
