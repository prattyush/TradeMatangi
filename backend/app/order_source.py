"""Who sent an order request, for the Order timing guardrail.

The AIHelper service calls the same HTTP routes as the website, so the backend cannot tell them apart by route. The AIHelper client
sends ``X-Order-Source: aihelper`` and this middleware keeps it for the length of the request, where ``check_order_timing`` reads it.
The header is a courtesy for the owner's own tooling, not a security boundary: the guardrail is a discipline aid.
"""
from contextvars import ContextVar

current_order_source: ContextVar[str | None] = ContextVar("order_source", default=None)


class OrderSourceMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        source = None
        for name, value in scope.get("headers", []):
            if name == b"x-order-source":
                source = value.decode("latin-1").strip().lower() or None
                break
        token = current_order_source.set(source)
        try:
            await self.app(scope, receive, send)
        finally:
            current_order_source.reset(token)
