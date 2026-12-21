# Hilbert 1.1.0 Stable - Release Preparation TODO

## 📜 1. Licensing (Code Edits Required)
- [x] **Choose License**: Determine if GPL-3.0 or MIT is preferred (GPL-3.0 matches KWin natively).
- [x] **Create LICENSE File**: Add the official license file to the repository root.
- [x] **Code Headers**: Inject standard SPDX license headers / copyright notices into all `.js`, `.py`, and `.qml` files.

## 📚 2. Documentation Updates
- [x] **Update Documentation Files**: Ensure any architecture documentation reflects the new modular layout engines and recent optimizations.
- [ ] **Update README.md**: Create a high-quality storefront file containing:
  - Hero Image / Badges
  - GIFs / Video Demos of layouts
  - Features List (Wayland support, Niri layouts, RAM optimizations)
  - Clear CLI & manual installation instructions

## 🚀 3. Release Files & Tracking
- [x] **CHANGELOG.md**: Create a dedicated changelog file tracking Added, Changed, Fixed, and Removed features for version 1.1.0.
- [ ] **GitHub Release**: Draft a GitHub release with the `hilbert.kwinscript` bundle and the Python dependencies attached.

## 🛠️ 4. Automation & Repository Quality
- [x] **GitHub Issue Templates**: Create `.github/ISSUE_TEMPLATE/bug_report.md` prompting users for Plasma version, Wayland/X11, and `journalctl` logs.
- [x] **Contributing Guidelines**: Create `CONTRIBUTING.md` to guide community PRs and bug reports.
- [x] **GitHub Actions (CI/CD)**: Write `.github/workflows/release.yml` to automatically build `package.sh` and deploy `.kwinscript` on future git tags.

## 🌍 5. KDE Store (Pling) Publication
- [x] **Metadata Prep**: Double check `metadata.json` has all required fields for the KDE Store (author, email, description).
- [x] **Publish**: Upload `hilbert.kwinscript` to store.kde.org so users can natively install it via Plasma System Settings.
