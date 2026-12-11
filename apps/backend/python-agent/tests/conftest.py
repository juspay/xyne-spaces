"""Test setup: the agent's own packages on the path; the SDKs the units under test only import
(LiveKit, Google Cloud, AWS, OpenAI, Redis) stubbed when they aren't installed, so these tests
run without the agent's full (GPU-sized) environment."""
import importlib.abc
import importlib.machinery
import importlib.util
import os
import sys
import types
from unittest.mock import MagicMock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

_STUBBED_ROOTS = {"livekit", "google", "boto3", "botocore", "openai", "redis"}


class _StubModule(types.ModuleType):
    def __getattr__(self, attr):
        if attr.startswith("__"):
            raise AttributeError(attr)
        value = MagicMock(name=f"{self.__name__}.{attr}")
        setattr(self, attr, value)
        return value


class _StubFinder(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    def find_spec(self, fullname, path, target=None):
        if fullname.split(".")[0] not in _STUBBED_ROOTS:
            return None
        return importlib.machinery.ModuleSpec(fullname, self, is_package=True)

    def create_module(self, spec):
        module = _StubModule(spec.name)
        module.__path__ = []
        return module

    def exec_module(self, module):
        pass


for _root in list(_STUBBED_ROOTS):
    if importlib.util.find_spec(_root) is not None:
        _STUBBED_ROOTS.discard(_root)
sys.meta_path.insert(0, _StubFinder())

# The private xyne_object_crypto is replaced by a labelled, non-cryptographic stand-in (see
# fake_object_crypto.py): these tests cover the agent around it, the package's own tests (private
# repo) cover the cryptography. Always the stand-in, so the result never depends on the machine.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fake_object_crypto  # noqa: E402

sys.modules["xyne_object_crypto"] = fake_object_crypto
