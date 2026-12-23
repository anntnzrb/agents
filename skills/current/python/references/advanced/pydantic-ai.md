# Pydantic AI reference (v2)


## Section index

- [1. Agent Constructor](#1-agent-constructor)
- [2. Model Strings](#2-model-strings)
- [3. Tools](#3-tools)
  - [Decorator syntax](#decorator-syntax)
  - [`RunContext[Deps]`](#runcontextdeps)
- [4. Structured Output](#4-structured-output)
- [5. Async vs Sync](#5-async-vs-sync)
- [6. Dependencies](#6-dependencies)
- [7. Error Types & Retrying from a Tool](#7-error-types-retrying-from-a-tool)
- [8. Logfire Integration](#8-logfire-integration)
- [9. Minimal Complete Snippets](#9-minimal-complete-snippets)
  - [(a) Basic agent with structured output](#a-basic-agent-with-structured-output)
  - [(b) Agent with tools and dependencies](#b-agent-with-tools-and-dependencies)
  - [(c) Async streaming](#c-async-streaming)
- [Version Notes](#version-notes)

## Index

Read the section whose heading matches the task; use heading search before loading unrelated detail.

> Canonical patterns for wiring Pydantic AI agents, checked against v2.84.
> Source: [ai.pydantic.dev](https://ai.pydantic.dev) and its [upgrade guide](https://ai.pydantic.dev/changelog/).

---

## 1. Agent Constructor

```python
from pydantic_ai import Agent

agent = Agent(
    "openai:gpt-6.2-sol",  # model (str | Model | None)
    output_type=MyOutputModel,  # structured output type; default=str
    instructions="You are a...",  # static or callable instructions
    system_prompt="Be concise.",  # static system prompt(s)
    deps_type=MyDeps,  # dependency type for type-checking only
    name="my-agent",  # optional, inferred from var name if omitted
    retries=1,  # int, or AgentRetries to set tool and output retries separately
    tools=[my_tool],  # list of Tool objects or plain functions
    defer_model_check=False,  # set True to skip env-var check at init time
    end_strategy="graceful",  # default; 'early' skips tools requested with the output
)
```

---

## 2. Model Strings

Format: `provider:model-name`. The framework infers the provider from the prefix.

|Provider prefix|Example|
|---|---|
|`openai:`|`'openai:gpt-6.2-sol'` (Responses API; `openai-chat:` selects Chat Completions)|
|`anthropic:`|`'anthropic:claude-opus-5-6'`, `'anthropic:claude-sonnet-5-6'`|
|`google:`|`'google:gemini-4-neon'` (Gemini API)|
|`google-cloud:`|`'google-cloud:gemini-4-neon'`|
|`bedrock:`|`'bedrock:global.anthropic.claude-sonnet-5-6'`|
|`xai:`|`'xai:grok-4.7'`|
|`deepseek:`|`'deepseek:deepseek-chat'`|
|`gateway/...`|`'gateway/openai:gpt-6.2-sol'` (Pydantic AI Gateway)|

The default install covers OpenAI, Anthropic, and Google. Add an extra for the others, for example `pydantic-ai-slim[bedrock]` or `pydantic-ai-slim[xai]`. V2 removed the `google-gla:`, `google-vertex:`, and `grok:` prefixes.

Model can also be omitted at construction and passed per-run: `agent.run(prompt, model='openai:gpt-6.2-sol')`.

---

## 3. Tools

### Decorator syntax

```python
from pydantic_ai import Agent, RunContext

agent = Agent("openai:gpt-6.2-sol", deps_type=str)


@agent.tool  # default: receives RunContext as first arg
async def greet(ctx: RunContext[str], name: str) -> str:
    return f"Hello {ctx.deps}, {name}!"


@agent.tool_plain  # no context needed
async def roll_dice(sides: int) -> int:
    import random

    return random.randint(1, sides)
```

### `RunContext[Deps]`

First parameter of `@agent.tool` functions. Carries:

- `ctx.deps`: the dependency instance
- `ctx.model`: the model being used
- `ctx.usage`: token usage so far
- `ctx.messages`: conversation history
- `ctx.retry` / `ctx.max_retries`: current retry count
- `ctx.agent`: the running agent instance

Use `@agent.tool_plain` when the tool does **not** need any of the above.

---

## 4. Structured Output

Pass a Pydantic `BaseModel` (or `bool`, `int`, `list[str]`, etc.) as `output_type`. The result is accessed via `.output`.

```python
from pydantic import BaseModel
from pydantic_ai import Agent


class City(BaseModel):
    name: str
    country: str
    population_millions: float


agent = Agent("openai:gpt-6.2-sol", output_type=City)
result = agent.run_sync("Tell me about Tokyo")
print(result.output)  # City(name='Tokyo', country='Japan', ...)
print(result.output.name)  # 'Tokyo'
```

---

## 5. Async vs Sync

|Method|Mode|Returns|
|---|---|---|
|`await agent.run(prompt, ...)`|async|`AgentRunResult[OutputDataT]`|
|`agent.run_sync(prompt, ...)`|sync|`AgentRunResult[OutputDataT]`|
|`async with agent.run_stream(prompt, ...) as response:`|async streaming|`StreamedRunResult`|

```python
# Sync
result = agent.run_sync("What is the capital of Italy?")
print(result.output)

# Async
result = await agent.run("What is the capital of France?")
print(result.output)

# Streaming
async with agent.run_stream("What is the capital of the UK?") as response:
    async for text in response.stream_text():
        print(text, end="")
    # After streaming finishes:
    print(response.output)
```

`run_sync()` is a convenience wrapper over `loop.run_until_complete(self.run(...))`. Do not use it inside an active async context.

---

## 6. Dependencies

Use a `@dataclass` container, pass the **type** to `deps_type`, and pass an **instance** to `deps` at run time.

```python
from dataclasses import dataclass
import httpx2
from pydantic_ai import Agent, RunContext


@dataclass(frozen=True, slots=True)
class Deps:
    api_key: str
    http_client: httpx2.AsyncClient

agent = Agent(
    "openai:gpt-6.2-sol",
    deps_type=Deps,
)


@agent.tool
async def fetch_data(ctx: RunContext[Deps], endpoint: str) -> str:
    r = await ctx.deps.http_client.get(
        endpoint,
        headers={"Authorization": f"Bearer {ctx.deps.api_key}"},
    )
    r.raise_for_status()
    return r.text


async def main() -> None:
    async with httpx2.AsyncClient() as client:
        deps = Deps(api_key="sk-...", http_client=client)
        result = await agent.run("Get /users", deps=deps)
        print(result.output)
```

---

## 7. Error Types & Retrying from a Tool

```python
from pydantic_ai import Agent, ModelRetry, UnexpectedModelBehavior, capture_run_messages

agent = Agent("openai:gpt-6.2-sol", retries=3)


@agent.tool_plain
def calc_volume(size: int) -> int:
    if size == 42:
        return size**3
    raise ModelRetry("Please try again with size 42.")


with capture_run_messages() as messages:
    try:
        result = agent.run_sync("Get the volume of a box with size 6.")
    except UnexpectedModelBehavior as e:
        print("Error:", e)  # "Tool 'calc_volume' exceeded max retries count of 3"
        print("Cause:", e.__cause__)  # ModelRetry('Please try again...')
        print("Messages:", messages)
```

- **`ModelRetry`**: raise from a tool, output validator, or capability hook to ask the model to retry
- **`UnexpectedModelBehavior`**: raised when the retry limit is exceeded or the model API returns an unrecoverable error
- **`capture_run_messages()`**: context manager that records all messages exchanged during a run for debugging

---

## 8. Logfire Integration

One-line setup if the `logfire` extra is installed (included in the default `pydantic-ai` package):

```python
import logfire

logfire.configure()  # reads token from .logfire directory
logfire.instrument_pydantic_ai()  # auto-traces all agent runs
```

Without Logfire, call `Agent.instrument_all()` to emit OpenTelemetry spans for every agent. V2 removed the `instrument=` constructor argument.

---

## 9. Minimal Complete Snippets

### (a) Basic agent with structured output

```python
from pydantic import BaseModel
from pydantic_ai import Agent


class City(BaseModel):
    name: str
    country: str


agent = Agent("openai:gpt-6.2-sol", output_type=City)
result = agent.run_sync("Tell me about Paris")
print(result.output)  # City(name='Paris', country='France')
```

### (b) Agent with tools and dependencies

```python
from dataclasses import dataclass
from pydantic_ai import Agent, RunContext


@dataclass(frozen=True, slots=True)
class Deps:
    api_key: str


agent = Agent("openai:gpt-6.2-sol", deps_type=Deps)


@agent.tool
async def get_secret(ctx: RunContext[Deps], code: str) -> str:
    if code == "1234":
        return f"secret-for-{ctx.deps.api_key}"
    return "wrong code"


result = agent.run_sync("My code is 1234", deps=Deps(api_key="sk-abc"))
print(result.output)
```

### (c) Async streaming

```python
import anyio
from pydantic_ai import Agent

agent = Agent("openai:gpt-6.2-sol")


async def main() -> None:
    async with agent.run_stream("Write a haiku about Python") as response:
        async for text in response.stream_text():
            print(text, end="")
        print("\n---")
        print("Final:", response.output)


anyio.run(main)
```

## Version Notes

- V2 is the stable line. Features deprecated in a V2 release keep working until V3. Read the [upgrade guide](https://ai.pydantic.dev/changelog/) before moving a V1 project
- V1 code to migrate on sight: `result_type`, `result.data`, `output_retries=`, `instrument=`, and the removed provider prefixes above
- `end_strategy` now defaults to `'graceful'`: function tools requested in the same response as the output tool run, including their side effects
