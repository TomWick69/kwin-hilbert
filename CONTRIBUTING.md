# Contributing to Hilbert

First off, thank you for considering contributing to Hilbert! It's people like you that make this community such a great place.

## Where do I go from here?

If you've noticed a bug or have a feature request, please open an issue on the project's GitHub Issues page using the provided templates.

## How to build and test locally

Because Hilbert is a KWin script for Plasma 6, testing it requires a Wayland session.

1. Clone the repository.
2. Make your edits in the `src/` directory.
3. Run the packager script with the live-reload flag:
   ```bash
   ./package.sh --live-reload
   ```
   This will automatically generate the `hilbert.kwinscript` bundle, install it via `kpackagetool6`, and load it into the running KWin session without requiring you to log out!

## Pull Requests
- Please ensure your pull request adheres to the project's architecture. Avoid placing UI code in the `src/script/` backend directory.
- All files listed in `package.sh` are joined into one script. Keep each `import` on one line, and give every top-level name a unique name.
- Test your changes thoroughly on a native Plasma 6 Wayland session.
- Document any new layout algorithms or KWin workarounds in the `Documentation/` folder.
