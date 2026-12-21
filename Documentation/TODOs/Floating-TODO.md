# Floating Layout - TODO

## Current State
- Active and stable.

## Historical Notes
- **Glued Window Bug (Fixed)**: Windows in `All Floating` layout were previously observed sizing down and stacking directly on top of one another ("glued" in place where mouse dragging/moving failed). Fixed floating window rules & geometry to cleanly release movement constraints and restore normal window geometry before tiling.
