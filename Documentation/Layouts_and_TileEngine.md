# Hilbert Layouts & Wayland Tile Engine Architecture

This document details the core mathematical models and Plasma 6 Wayland tile tree algorithms implemented in `/src/script/layouts/` and `/src/script/utils/GeometryUtils.js`.

---

## Overview of Core Layouts

```mermaid
classDiagram
    class LayoutEngine {
        +String id
        +String name
        +applyLayout(rootTile, windows, output)*
    }
    class DwindleLayout {
        +applyLayout(rootTile, windows, output)
    }
    class ScrollableNiriLayout {
        +int columnCapacity
        +bool tabbedSubSplit
        +applyLayout(rootTile, windows, output)
    }
    class MasterStackLayout {
        +int masterCount
        +float masterRatio
        +applyLayout(rootTile, windows, output)
    }
    class FloatingLayout {
        +applyLayout(rootTile, windows, output)
    }

    LayoutEngine <|-- DwindleLayout
    LayoutEngine <|-- ScrollableNiriLayout
    LayoutEngine <|-- MasterStackLayout
    LayoutEngine <|-- FloatingLayout
```

---

## 1. Dwindle Layout (Hyprland-style)
- **Identifier:** `dwindle`
- **Class:** `DwindleLayout`
- **Algorithm:**
  - Builds a recursive binary tree where each new window splits the **focused** window's tile across its longer side, as in Hyprland. **New Window Placement** only applies to Columns.
  - The new window goes to the right of the focused one, or below it if the tile is taller than wide. Older windows never change sides. Opening windows one after another, each taking the focus, gives:
    ```
    +-------------------+-------------------+
    |                   |         2         |
    |         1         +---------+---------+
    |                   |         |    4    |
    |                   |    3    +----+----+
    |                   |         | 5  | 6  |
    +-------------------+---------+----+----+
    ```
  - If the focused tile is too small to split (parts under about 100 px, or under the window's minimum size, which KWin sets to at least 150 x 150 for windows with a title bar), the largest tile with enough room is split instead.
  - `Meta+Return` swaps the focused window with the largest tile. Pressing it again swaps them back.

---

## 2. Scrollable Column Layout (Niri-style)
- **Identifier:** `niri-scrollable`
- **Class:** `ScrollableNiriLayout`
- **Algorithm:**
  - This layout simulates an infinite horizontal canvas. The physical screen acts as a "Viewport" bounding box sliding across this canvas.
  - Architecture is divided into `NiriGrid` (manages proportional `widthRatio` and vertical `heightRatios` of all columns and windows) and `NiriViewport` (calculates the pixel-perfect sliding slice of the grid that should be visible on screen based on Karousel vs. Niri centering logic).
  - Supports vertical stacking within columns. When a window is resized vertically, the layout math adjusts its `heightRatios` within the stack instead of modifying absolute pixels, keeping the grid flawlessly proportionate.

---

## 3. Master & Stack Layout (DWM / Krohnkite style)
- **Identifier:** `master-stack`
- **Class:** `MasterStackLayout`
- **Algorithm:**
  - Top-level split divides the monitor horizontally into **Master Column** (Left, e.g., 55% ratio) and **Stack Column** (Right, e.g., 45% ratio).
  - Multiple windows allocated to Master or Stack are sub-split vertically (`DIRECTION_VERTICAL`).

---

## 4. All Floating Layout
- **Identifier:** `floating`
- **Class:** `FloatingLayout`
- **Algorithm:**
  - Iterates through all normal windows on the active screen and sets `window.tile = null`.
  - Disables KWin tiling constraints, allowing standard unconstrained mouse drag and resize operations.
  - Used for newly connected secondary monitors if **Start New Monitors in Floating Mode** is on.

---

## File Reference Table

| Module | Absolute File Path | Description |
| :--- | :--- | :--- |
| **Base Interface** | `/src/script/core/LayoutEngine.js` | Abstract base layout engine contract |
| **Dwindle Layout** | `/src/script/layouts/DwindleLayout.js` | Hyprland-style recursive binary Dwindle layout |
| **Niri Wrapper** | `/src/script/layouts/ScrollableNiriLayout.js` | KWin lifecycle wrapper for the Niri algorithm |
| **Niri Grid Math** | `/src/script/layouts/niri/NiriGrid.js` | Abstract math for horizontal columns and vertical proportional stacks |
| **Niri Viewport** | `/src/script/layouts/niri/NiriViewport.js` | Calculates visible screen projection based on scrolling/centering mode |
| **Master-Stack** | `/src/script/layouts/MasterStackLayout.js` | DWM-style Master and vertical Stack columns |
| **All Floating** | `/src/script/layouts/FloatingLayout.js` | Sets `window.tile = null` across workspace |
| **Layout Manager** | `/src/script/core/LayoutManager.js` | Manages layouts, cycling, and applying to screens |
