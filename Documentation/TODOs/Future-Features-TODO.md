# Future Features

This document tracks feature requests and quality-of-life improvements planned for later in the development cycle, after core architectural stabilization is complete.

## Layout Configuration
- [ ] **Columns Default Width Option**: Add a globally configurable setting to let users define the default proportional width of all new columns in the Niri layout (e.g., overriding the hardcoded 100% / 50% / 40% math).
- [ ] **Increase/Decrease Columns Width Shortcuts**: Introduce global keybindings to universally step the width of all columns up or down simultaneously.
- [ ] **Swap Modes Option**: Option to select between "Swap Places and Dimensions" or "Swap Places Only". ("Swap Places Only" will be the default for Columns layout).
- [ ] **Maximize Window Width Shortcut**: Maximizes the current window width until it covers the whole screen (accounting gaps) or its max width is reached.
- [ ] **Minimize Window Width Shortcut**: Minimizes the window width until it reaches the default Columns width, or the app's internal recommended minimum width.
- [ ] **Tabbed / Stacked Columns**: Ability to toggle a column into a stacked mode where windows overlap and only the active one is visible (like browser tabs).
- [ ] **Center Column Override**: A shortcut to forcefully center the currently focused column on screen, temporarily overriding lazy scrolling physics.

## Aesthetics & Borders
- [ ] **Rounded Corners & Window Borders**: Bring native, customizable aesthetic tiling borders directly into Plasma 6.

## Advanced Layout State
- [ ] **Per-Screen Layouts**: Independent layout memory for multi-monitor setups (e.g., Dwindle on ultrawide, Columns on laptop).
- [ ] **Per-Virtual Desktop Layouts**: Isolate entirely unique tiling engines and rules on a per-desktop basis.

## Advanced Padding Setup
- [ ] **User-Defined Gaps**: Build out advanced UI workflows for granular user-defined gap presets.
- [ ] **Per-Layout Gaps**: Implement layout-specific gap memory (e.g., Dwindle gets 10px padding, while Niri Columns gets 0px padding).
- [ ] **Auto-Calculated Smart Gaps**: Auto-calculate and suggest the mathematically perfect gap size based on screen resolution and UI scaling.

## UI & Optimization
- [ ] **Tray Applet Keybinds Configuration Tab**: Add a dedicated tab in the Tray applet for configuring both Hilbert and essential non-Hilbert keybindings (desktop switch, move to desktop, minimize/maximize/close). 
  - **Features**:
    - Highlight recommended available keybinds in **green**.
    - Highlight overlapping/conflicting keybinds in **orange**.
    - Interactive recording: Clicking a keybind text prompts the user to press the desired combination.
    - Format example: `Focus Right             [Meta + RightArrow]`
    - An "Apply Keybinds" button at the bottom to bulk-save configurations.
- [ ] **Tray Applet Optimization Tab**: Add a tab for suggesting and auto-configuring optimal KDE system settings (e.g., setting KWin's Focus mode to "Focus on mouse hover" with 0ms delay) to maximize Hilbert's scrolling performance.
- [ ] **Configure Shortcuts Menu**: Add a direct 'Configure Shortcuts' menu option to the Tray Applet right-click context menu.
