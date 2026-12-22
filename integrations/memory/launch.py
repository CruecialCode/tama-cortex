"""Starts Hindsight with its secrets read from files.

A secret given in an argument or a variable shows in the process list, and a variable is inherited by
every process Hindsight starts.
"""

import os
from pathlib import Path

from hindsight_api.extensions.builtin.tenant import ApiKeyTenantExtension


class KeyFileTenant(ApiKeyTenantExtension):
    """Hindsight's own one-key check, with the key read from a file."""

    def __init__(self, config):
        super().__init__({**config, "api_key": Path(config["key_file"]).read_text().strip()})


def main():
    import hindsight_api.main as server
    from hindsight_api.config import _get_raw_config, clear_config_cache

    # Hindsight loads the first .env above where it runs, over what it was given: one in your home
    # directory could open it to the network. It is given all it needs.
    server.load_dotenv_for_entrypoint = lambda: None

    key_file = os.environ.get("TAMA_CORTEX_LLM_KEY_FILE")
    if key_file:
        os.environ["HINDSIGHT_API_LLM_API_KEY"] = Path(key_file).read_text().strip()
        # Importing Hindsight already built its configuration, without the key.
        clear_config_cache()
        _get_raw_config()
        # It is read and kept now: what Hindsight starts from here on doesn't get it.
        del os.environ["HINDSIGHT_API_LLM_API_KEY"]

    server.main()


if __name__ == "__main__":
    main()
