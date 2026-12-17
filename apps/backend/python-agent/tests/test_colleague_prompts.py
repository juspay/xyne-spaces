"""Xyne Colleague's prompts from claw-auth (prompts.load): claw-auth's when set, the built-in ones otherwise."""
import asyncio

from colleague import prompts


def _load(answer):
    async def fetch():
        if isinstance(answer, Exception):
            raise answer
        return answer
    return asyncio.run(prompts.load(fetch))


def test_any_failure_or_empty_config_is_the_built_in_prompts():
    for answer in (RuntimeError("503"), None, {}, {"config": None}, {"config": {"voicePrompt": "  ", "routerPrompt": 7}}):
        assert _load(answer) == prompts.Prompts()


def test_claw_auth_prompts_win_field_by_field():
    loaded = _load({"success": True, "config": {"voicePrompt": " Be terse. ", "routerPrompt": None}})
    assert (loaded.voice, loaded.router, loaded.source) == ("Be terse.", prompts.Prompts().router, "claw-auth")


def test_the_prompts_are_what_the_models_get():
    assert prompts.instructions(persona="Be terse.").startswith("Be terse.\n\nToday is ")
    assert prompts.instructions().startswith(prompts.Prompts().voice)
    routed = prompts.router(busy="the release notes", asked="", confirming=False, recent="", base="Route it.")
    assert routed.startswith("Route it. Xyne Colleague's background agent is working on this now")
    assert prompts.router(busy="", asked="", confirming=False, recent="") == prompts.Prompts().router
