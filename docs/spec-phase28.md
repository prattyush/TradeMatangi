### Guardrail Addition

Just adding another guardrail to the list.

#### Order
This will have a setting, which will take the candle interval (3 min, 5 min). Once that is fixed, default can be 3 min. When enabled it will block all orders placement, modification outside of 10 seconds before bar closing and 10 mins after bar closing. So, user will have only 20 seconds to modify stoploss, place new orders, or auto stop automatically placing orders.

However, any target or strategy already placed will execute, let say price reaches stoploss it would obviously exit. If price reaches target strategy it will convert the orders to limit and exit.

What I mean by blocking order and strategy modifications, is all manual actions are prohibited except those 20 seconds, 10 before and 10 after bar closing.

This guardrail is specifically, designed to create more disipline in users, and prevent them from taking panic entries or exits.


### Dynamic GuardRails

These Guardrails, can be enabled or disabled during a trading session. These Guardrails whether to enable or not, can you present as dropdown with tick boxes against them, and this dropdown menu can sit beside layout or other menus, or somewhere else.

Feel free to decide the UI. Just that these guardrails can be enabled and disabled during trading.


#### Block Rectangle

It is a guardrail with requires, users draw a rectangle on the chart, the condition is that the price should be inside the triangle when drawn. Once the drawing is complete, it would block any order placement, until the price crosses the boundaries of the rectangle, but only at the end of bar. So, if the high of the bar crosses the boundary but the close doesn't, it will remain blocked.