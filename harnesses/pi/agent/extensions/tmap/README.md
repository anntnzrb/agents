# Resume with a period

Send `.` on its own to resume unfinished work. Surrounding whitespace is fine. Images, custom turns such as background job notifications, and all other text pass through unchanged.

Pi keeps the period as the user message. The `before_agent_start` hook appends the continuation instruction to the system prompt for that run only.
