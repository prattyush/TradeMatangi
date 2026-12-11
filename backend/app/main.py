import logging
import logging.handlers
import sys
import os
import time
import asyncio
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.request_logging import RequestLoggingMiddleware
from app.order_source import OrderSourceMiddleware

from app.routers import browse, swing
from app.config import LOG_DIR
from app.routers import data, simulation, trading, stream, orders, wallet, auth, analysis, strategies, users, admin, kotak, breeze, guardrails, internal, pattern_logger, snapshots, chart_structures, labels, fine_structures, desktop, desktop_persistence, desktop_live, desktop_replay, desktop_trading, desktop_settings, performance, desktop_analysis, desktop_patterns, desktop_games, behavior, video_links, whatif, deep_dive, day_notes, day_score, day_summary, review, playbook


def _configure_logging() -> None:
    # pytest imports app.main to get the FastAPI app object; skip the file
    # handler so test log output never pollutes backend.log.
    if "pytest" in sys.modules:
        return

    LOG_DIR.mkdir(parents=True, exist_ok=True)
    log_file = LOG_DIR / "backend.log"

    fmt = logging.Formatter(
        "%(asctime)s %(levelname)-8s %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )

    # Daily rotating handler — one file per day, keep last 30 days.
    # Rotated files are named backend.log.YYYY-MM-DD (suffix added automatically).
    fh = logging.handlers.TimedRotatingFileHandler(
        log_file, when="midnight", backupCount=30, encoding="utf-8", utc=False
    )
    fh.setLevel(logging.DEBUG)
    fh.setFormatter(fmt)

    root = logging.getLogger()
    # Only add if not already configured (uvicorn may have set up handlers)
    if not any(isinstance(h, logging.handlers.TimedRotatingFileHandler) for h in root.handlers):
        root.addHandler(fh)

    # Ensure our app loggers show at DEBUG level
    for name in ("app", "uvicorn", "uvicorn.access", "uvicorn.error"):
        logging.getLogger(name).setLevel(logging.DEBUG)

    logging.getLogger(__name__).info("Logging initialised — file: %s", log_file)


_configure_logging()

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # asyncio.to_thread() shares one process-wide executor, sized by default
    # to min(32, cpu_count + 4) — as few as ~6 threads on a small EC2
    # instance. Every blocking Kotak SDK call and DynamoDB call in this app
    # goes through to_thread, and the Kotak SDK itself can take up to ~90s
    # worst case per call during a broker outage (3 retries x 30s timeout).
    # With a running real session polling heartbeat/reports continuously,
    # a handful of such slow calls can exhaust the default pool and stall
    # *every* unrelated request (even GET /api/data/historical) behind it —
    # this is the leading hypothesis for a full-process outage during a
    # Kotak slowdown. Give the executor real headroom so one broker's bad
    # day can't take the whole single-worker process down with it.
    from concurrent.futures import ThreadPoolExecutor
    asyncio.get_running_loop().set_default_executor(ThreadPoolExecutor(max_workers=64))

    from app.services.kotak_protection import startup as start_protection
    start_protection()
    from app.services.user_service import seed_user
    from app.services.desktop_paper_eod import reconciliation_loop
    seed_user()
    paper_reconciler = asyncio.create_task(reconciliation_loop())
    from app.services.swing_portfolio_service import startup as start_swing
    start_swing()
    from app.services.real_sessions import startup as start_real
    start_real()
    from app.services.order_service import exit_reconciliation_loop
    exit_reconciler = asyncio.create_task(exit_reconciliation_loop())
    diagnostics = None
    if os.getenv("TRADING_PERFORMANCE_DIAGNOSTICS") == "1":
        from app.services.performance_diagnostics import monitor_loop_lag
        diagnostics = asyncio.create_task(monitor_loop_lag())
    try:
        yield
    finally:
        from app.services.kotak_protection import shutdown as shutdown_protection
        await shutdown_protection()
        from app.services.protection_recovery import shutdown
        await shutdown()
        from app.services.real_trading_day import shutdown as shutdown_day_jobs
        await shutdown_day_jobs()
        from app.services.real_sessions import shutdown as shutdown_real
        await shutdown_real()
        from app.services.real_close import shutdown as shutdown_close_jobs
        await shutdown_close_jobs()
        from app.services.kotak_reports import shutdown as shutdown_reports
        await shutdown_reports()
        if diagnostics:
            diagnostics.cancel()
            try:
                await diagnostics
            except asyncio.CancelledError:
                pass
        from app.services.swing_portfolio_service import shutdown as shutdown_swing
        await shutdown_swing()
        from app.services.market_data import get_hub
        get_hub().shutdown()
        from app.services.kotak_service import get_service as get_kotak
        await asyncio.to_thread(get_kotak().shutdown)
        from app.services.kite_execution import get_service as get_kite_execution
        await asyncio.to_thread(get_kite_execution().shutdown)
        exit_reconciler.cancel()
        try:
            await exit_reconciler
        except asyncio.CancelledError:
            pass
        paper_reconciler.cancel()
        try:
            await paper_reconciler
        except asyncio.CancelledError:
            pass


app = FastAPI(
    title="TradeMatangi Backend",
    description="Simulated trading platform API — Phase III",
    version="0.3.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Request-Id"],
)
app.add_middleware(RequestLoggingMiddleware)
app.add_middleware(OrderSourceMiddleware)

app.include_router(swing.router,prefix="/api")
app.include_router(swing.router,prefix="/api/desktop/v1",include_in_schema=False)
app.include_router(browse.router, prefix="/api")
app.include_router(browse.router, prefix="/api/desktop/v1", include_in_schema=False)
app.include_router(auth.router)
app.include_router(desktop.router)
app.include_router(desktop_persistence.router)
app.include_router(desktop_live.router)
app.include_router(desktop_replay.router)
app.include_router(desktop_trading.router)
app.include_router(desktop_settings.router)
app.include_router(data.router)
app.include_router(simulation.router)
app.include_router(trading.router)
app.include_router(stream.router)
app.include_router(orders.router)
app.include_router(wallet.router)
app.include_router(analysis.router)
app.include_router(desktop_analysis.router)
app.include_router(desktop_patterns.router)
app.include_router(desktop_games.router)
app.include_router(strategies.router)
app.include_router(users.router)
app.include_router(admin.router)
app.include_router(kotak.router)
from app.routers import execution_brokers
app.include_router(execution_brokers.router)
app.include_router(breeze.router)
app.include_router(guardrails.router)
app.include_router(internal.router)
app.include_router(pattern_logger.router)
app.include_router(deep_dive.router)
app.include_router(snapshots.router)
app.include_router(chart_structures.router)
app.include_router(labels.router)
app.include_router(behavior.router)
app.include_router(video_links.router)
app.include_router(whatif.router)
app.include_router(day_notes.router)
app.include_router(review.router)
app.include_router(playbook.router)
app.include_router(day_score.router)
app.include_router(day_summary.router)
app.include_router(fine_structures.router)


@app.get("/health")
async def health():
    return {"status": "ok"}


if os.getenv("TRADING_PERFORMANCE_DIAGNOSTICS") == "1":
    from app.services import performance_diagnostics as diagnostics

    @app.middleware("http")
    async def trading_request_timing(request, call_next):
        started = time.monotonic()
        try:
            return await call_next(request)
        finally:
            path = request.url.path
            if path.startswith(("/api/orders", "/api/snapshots", "/api/data")):
                category = path.split("/")[2]
                diagnostics.count(category + "_request_calls")
                diagnostics.observe(category + "_request_ms", (time.monotonic() - started) * 1000)

# Phase 20 read-only analytics boundary.
app.include_router(performance.router)
