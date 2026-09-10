"""Check that provider configuration reaches the isolated backend only."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "local_test_service", Path(__file__).with_name("local-test-service.py"))
service = importlib.util.module_from_spec(spec)
spec.loader.exec_module(service)


class BackendEnvironmentTest(unittest.TestCase):
    def test_anthropic_config_survives_without_inheriting_production_state(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "backend-env.json").write_text(json.dumps({
                "SAVI_ANTHROPIC_API_KEY": "test-only-key",
                "SAVI_ANTHROPIC_MODEL": "test-model",
                "SAVI_OPENSUBTITLES_PROXY": "socks5://127.0.0.1:19080",
                "SAVI_TEST_DATABASE_URL": "postgres://localhost/test",
                "DATABASE_URL": "must-not-reach-backend",
                "SAVI_SEED_DATABASE_URL": "must-not-reach-backend",
            }))
            inherited = {"PATH": "/bin", "DATABASE_URL": "production",
                         "SAVI_SEED_DATABASE_URL": "production",
                         "SAVI_ANTHROPIC_API_KEY": "wrong-stack"}
            with patch.dict(os.environ, inherited, clear=True), patch.object(os, "execve") as execute:
                service.run_backend(root)
            binary, args, env = execute.call_args.args
            self.assertEqual(binary, str(root / "savi-local-test"))
            self.assertEqual(args, [binary])
            self.assertEqual(env["SAVI_ANTHROPIC_API_KEY"], "test-only-key")
            self.assertEqual(env["SAVI_ANTHROPIC_MODEL"], "test-model")
            self.assertEqual(env["SAVI_OPENSUBTITLES_PROXY"], "socks5://127.0.0.1:19080")
            self.assertEqual(env["SAVI_TEST_DATABASE_URL"], "postgres://localhost/test")
            self.assertNotIn("DATABASE_URL", env)
            self.assertNotIn("SAVI_SEED_DATABASE_URL", env)


if __name__ == "__main__":
    unittest.main()
