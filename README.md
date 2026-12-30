# Python Scripts for ioBroker

A small, local script manager for Python inside ioBroker Admin. It provides a Python code editor, per-script configuration, start/stop/restart controls and an output console. It does **not** implement an ioBroker Python language runtime or package manager.

**Initial release (0.1.0).** Successfully tested by the maintainer on a local ioBroker installation. This is an early release intended for community testing; it is not yet a Stable repository release.

## Requirements

- ioBroker js-controller 6 or later, Admin 7 or later, Node.js 20 or later.
- Linux host recommended. POSIX process-group cleanup is supported; Windows only stops the main process.
- Python 3 installed on the actual ioBroker host (or inside its container).
- **Python, pip packages and virtual environments must be installed and maintained manually via SSH.** This adapter never installs Python, runs pip, discovers installations, or modifies a virtual environment.

## Installation

Install the current development release from GitHub on the ioBroker host (or use Admin’s custom URL installation):

```sh
iobroker url https://github.com/seikobu/ioBroker.pythonscripts
iobroker add pythonscripts
```

Alternatively use Admin's installation from a URL and paste the repository URL, then create an instance if one was not created automatically. Enable the Python Scripts tab in Admin's navigation if it is hidden. The tab communicates through ioBroker Admin's existing authenticated socket; there is no separate HTTP port.

For a locally built package, copy the `.tgz` onto the ioBroker host and use `iobroker url /absolute/path/to/iobroker.pythonscripts-0.1.0.tgz` (or install using the normal ioBroker local package workflow), then add an instance. Do not install into a global Node installation.

## Usage

1. Open **Python Scripts** in ioBroker Admin and choose the desired adapter instance.
2. Select **New**, name your script and paste or write Python in the editor. CodeMirror provides syntax highlighting, line numbers, search, undo and indentation.
3. In **Settings & environment**, configure the interpreter, optional autostart and variables.
4. Save, then Start. The output panel shows stdout, stderr, runtime events, PID and exit status.
5. Stop sends SIGTERM (then SIGKILL after 2.5 seconds if needed); Restart stops the existing run before launching the saved version. A completed script stays stopped; failures are not automatically retried.

Saving edits does not affect a running process. Restart to use new source or environment values. Autostart is opt-in per script and runs once when the adapter instance starts; this is not a scheduler or automatic crash-restart supervisor.

### Python executable

The instance settings define the default executable, initially `python3` (resolved from the adapter process's PATH). Each script inherits this default or overrides it using `python3` or an absolute path, e.g.:

- `/usr/bin/python3`
- `/usr/local/bin/python3.12`
- `/opt/venvs/telegram/bin/python3`

No shell or interpreter arguments are accepted. Verify from SSH that the executable and all required modules are accessible to the ioBroker service account.

### Environment variables

In the script settings, add a name and a value, for example `BOT_TOKEN`. Enable **Secret** for tokens/passwords. Access these normally in your script:

```python
import os

token = os.environ["BOT_TOKEN"]
print("Bot token configured:", bool(token))
```

The example intentionally never prints the token itself. Variables are passed to the script process, not inserted into source code. User-defined variables override inherited environment variables for that script. Secret values are encrypted via ioBroker's adapter encryption API before storage and are not returned by the editor API; use a new value to replace an existing secret. Non-secret values are visible in the editor. Secrets are redacted from captured output on a best-effort exact-line basis, but transformed, split, or otherwise exposed secrets cannot be guaranteed to be redacted. Do not log them.

### Script files and backups

Source code and settings are stored in the adapter instance data directory (normally `/opt/iobroker/iobroker-data/pythonscripts.0/scripts.json`). The saved source is materialized to `scripts/<uuid>/script.py` when launched; this directory is also the script's working directory. Deleting a script removes its adapter record but does not erase its working directory or files produced by the script. Back up the instance data and the ioBroker system secret together; the manifest declares the data folder for ioBroker backup support. Do not edit the database while the instance runs.

### Security and limitations

This adapter intentionally executes administrator-provided Python code with **the OS permissions of the ioBroker service account**. It is not a sandbox. Its code management API requires a per-instance access token stored in an administrator-only ioBroker state, in addition to the Admin message route. Restrict administrator privileges, use authenticated Admin and HTTPS where appropriate, and never expose ioBroker directly to the Internet. Anyone who can administer scripts can execute arbitrary code under the ioBroker service account, read data accessible to that account, or access other scripts' secrets. Do not run ioBroker as root.

- Output is held in memory (last 500 lines per current/most recent run), is not automatically sent to the ioBroker log, and is lost on adapter restart.
- Ordinary child processes in a POSIX process group are terminated on stop or normal adapter shutdown. Processes that detach themselves, or survive abrupt adapter/host failure, may require cleanup via SSH. Do not use this as a service supervisor for external daemons.
- Python scripts do not automatically gain the JavaScript adapter's getState/setState APIs; use an appropriate ioBroker integration separately, if needed.
- No pip, package manager, Python installer, or SSH terminal is provided.
- The initial release is English-language UI with English/German metadata and instance settings.

## Development

```sh
npm ci
npm test
npm run build
npm pack
```

The browser bundle is checked in so installation from GitHub does not depend on building the frontend on the ioBroker host. The tests use real Python processes and check persistence, masking, output, duplicate-run prevention, error reporting, graceful shutdown, and forced termination. The maintainer has also successfully tested the adapter on a local ioBroker Admin installation. The CI workflow runs the Python process tests, validates the package and exercises startup against a real js-controller.

## Changelog

### 0.1.0
- Initial release (tested on a local ioBroker installation): script storage/editor, interpreter override, environment variables, process controls, optional autostart, and output console.

## Links

- [ioBroker](https://www.iobroker.net/)
- [Python](https://www.python.org/)
- [Issues and feedback](https://github.com/seikobu/ioBroker.pythonscripts/issues)

## License

MIT. See [LICENSE](LICENSE).
