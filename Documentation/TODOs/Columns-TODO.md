# Scrollable Columns (Niri) - Refactor TODO

This document tracks the stabilization and architectural upgrade roadmap for the `ScrollableNiriLayout.js` engine to bring it to state-of-the-art parity with native Niri and Karousel.

## Phase 1: The 2D Grid Migration
- [x] **Implement 2D Object Model**: Refactor the flat `windows` array math into a `Grid -> Column -> Window` hierarchical array.
- [x] **Vertical Stacking**: Allow multiple windows to exist within a single column (sharing the vertical height).
- [x] **2D Matrix Swap Hook**: Implement `swapWindows` in the LayoutEngine interface so the 2D grid natively intercepts keyboard move/resize shortcuts instead of relying on flat array swaps.
- [x] **Keybinding Integration**: Implement logic to handle `Move Window Up/Down` and `Focus Up/Down` within a stacked column. (Completed via Niri Consume/Expel shortcuts).

## Phase 2: Viewport Physics & Scrollers
- [x] **Abstract Scrolling Math**: Move inline `currentScrollPx` calculation into dedicated, clean scrolling functions.
- [x] **Implement Lazy Scrolling**: If a focused window is already 100% visible inside the monitor's bounds, do *not* pan the viewport. Only pan when focusing a window that is offscreen or clipped.
- [x] **Support Multiple Modes**: Ensure Strict Center (Niri default) and Center Pairs (Karousel default) can be toggled via settings.

## Phase 3: Smart Compression
- [x] **Contextual Resizers**: When a column is resized by the user, dynamically calculate if it breaks the grid layout or monitor bounds.
- [x] **Graceful Clamping**: Automatically steal space from neighboring columns or clamp the maximum resize width to avoid ugly layout clipping.

## Phase 4: Integration & Quality Assurance
- [x] **Check Window Resize Logic**: Audit the resizing math to ensure it scales flawlessly alongside the new 2D grid and Lazy Scrolling constraints.
- [x] **Tray & QML Integration**: Wire up the Tray Applet GUI and native KDE configuration menus to expose the new physics options (like `niriScrollingMode`) *after* all core column features are locked in.
