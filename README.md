# text-diagram

Text diagram editor for markdown documents: type [ditaa](https://ditaa.sourceforge.net/)-style
ASCII diagrams and see them rendered live as SVG, entirely in the browser.

## Quick start

Download **[text-diagram.html](https://github.com/davidmdrpi/text-diagram/raw/main/text-diagram.html)**
and open it in any browser. It is a single self-contained file: no install, no server, no other
files, and it works offline. It never contacts any server (not even for fonts: it uses the fonts on
your computer), so nothing you draw, import or export leaves your machine.

## Usage

Type or paste ASCII in the left pane;
the right pane renders it. First pick which ditaa you're drawing for with the **ditaa** switch
above the preview: **Studio**, **0.10** (the default) or **0.9** (see [Which ditaa](#which-ditaa)).
Click a box or a line (in the text or the preview) to select it, then:

| Action | Buttons | Keys |
| --- | --- | --- |
| Move box, line (or the selected block) | ← ↑ ↓ → | `Alt+Arrows` |
| Resize box: the selected wall moves out / in | + − | `Alt+Shift+Arrows` (move the selected wall that way) |
| Toggle shape tag | `{c}` `{s}` `{d}` | |
| Box color: blue → green → yellow → red → pink → black → none | the color swatch (shows the box's color) | |
| Selected line: solid ↔ dashed; arrowhead → both ends → none | `──` / `┄┄`, `─▸` / `◂─▸` / `──` | |
| Delete the block selection, or the line / box at the caret | ⌫ | right-click → *Delete …* |
| Undo / redo | ↶ ↷ | `Ctrl+Z` / `Ctrl+Y` (`Ctrl+Shift+Z`) |

**Typing inside a box grows it** (the *Fit* checkbox in the toolbar, on by default), the way
inserting text naturally pushes the rest of a line along:

- When text would reach the right wall, the box widens on its own lines only. Arrows and boxes
  beside it move over to make room (a box beside it moves as a whole); lines above and below
  are untouched. Lines above and below are not re-routed: if one no longer meets what moved,
  fix it by hand or redraw it with a connection.
- Enter inside a box (or + on its bottom wall) adds a line to that box only: boxes beside it keep
  their size, the space and vertical wires around them stretch, and a horizontal arrow to a
  box beside it stays attached (that box moves down with the arrow if the arrow moves).
  What is below moves down, like a new line in a text editor.
- Diamonds grow around their centre so the wires on their top and bottom points stay attached
  (a lead-in wire on the left gets one character shorter).
- Backspace and Delete edit within the box and join lines; pasted text with line breaks becomes
  multiple lines. Text lives between the walls, and the box keeps one space before its right
  wall; an edit in a wall's own column (typing or Delete right before a wall, Backspace right
  after one) is editing the drawing, so it is plain text editing. Typing is never blocked: if
  a box can't grow safely, the keystroke simply goes in as plain text. Typing outside boxes is
  ordinary text editing, so you can always adjust anything by hand. (Toolbar and right-click
  actions that would break another box are refused with a red message instead.)

The + / − buttons follow the same rule (only the box's own lines shift). **Resizing moves the
wall you select**: click one of a box's four walls (in the editor, or near it in the preview), or
anywhere inside the box to select its nearest wall; the selected wall is highlighted in both.
**+** moves it out (top up, bottom down, left left, right right) and **−** moves it in, two
columns for a side wall, one row for the top or bottom. The wall stays selected, so pressing
again keeps going. `Alt+Shift+Arrows` move the selected wall the arrow's way (an arrow across
it moves the right or bottom wall). When there's no room at the left (or top)
edge, the rest of the drawing moves over to make it. This works for a box drawn around the
whole drawing too, with or without a legend below it, so it can grow in all four directions.

**Moving lines:** a line (connection) is selected like a box: put the caret on it, or click it in
the preview (it's highlighted in both). The arrow buttons and `Alt+Arrows` then move it, keeping it
connected:

- a straight line between two boxes moves sideways with both its ends, which slide along the
  walls (as far as the walls go);
- on a line with bends, the run (straight part) under the caret moves sideways; the runs on either
  side grow or shrink to follow, and an end on a wall slides along that wall. An end that joins
  another line at a T (a `*` dot or `+`) slides along that line the same way. The `+` an end
  leaves behind becomes plain wall (or line) again; a free end that comes to touch a box's wall
  is connected to it. Asked to move a run
  along its own length, the run next to it on that side moves instead (so ← on a left-right run
  moves the run at its left end);
- the line keeps its style (dashed, arrowheads, `+` connection points); a move that would leave a
  wall, fold the line back on itself, put a bend against a wall or leave an arrowhead without its
  shaft is refused with a message saying why;
- a label in the line's way, or right beside a line moving sideways, is pushed along with it
  (keeping a space on both sides) while there's room; after that the move is refused, naming
  the text in the way.

**Moving boxes keeps their connections:** when the arrow buttons or `Alt+Arrows` move a box,
every line attached to it stays attached. Lines on the walls it slides along move with it,
their other ends sliding along the far wall. When that wall runs out, the line is rerouted
(with a bend), keeping its arrowheads and dashes. Lines on the walls in front of and behind
the box get shorter or longer (a dashed one stays dashed). An arrowhead set in the wall
(`+---^---+`) counts as a connection point too.

Before a move is kept, every line is checked: each end must still be on the same point of the
moved box, the same wall of any other box, or the line it joins. A move that would cut a line,
leave one loose, join it to another line, leave an arrow without its shaft, put the box over
another one or make two boxes' walls touch is refused with a message saying why. Nothing
moves in that case. For a custom layout, edit the text by hand.

**Boxes inside boxes** grow into the empty space inside the box around them (typing, Enter,
the + button): the outer box never resizes on its own. A line attached to the wall that grows gets
shorter (keeping its arrowhead and at least one cell of shaft) instead of stopping it. If there isn't enough room you're told so;
make the outer box bigger first.

**Insert / overwrite** (the `INS` / `OVR` button at the bottom right, or the Insert key): in
overwrite mode typing replaces the character under the caret (shown as a highlighted cell),
Backspace and Delete blank characters instead of pulling text along, a click puts the caret on
the cell clicked (even past the end of a line), and paste writes over the text at the caret.
Nothing is auto-fitted in overwrite mode, even with *Fit* on: Enter is a plain line break and
typing over a selection is plain replacement.

In both modes, clicking in blank space (past the end of a line, or on an empty line) puts the caret
right there, shown as a thin bar: what you type or paste starts at that spot, with spaces filled
in up to it, so a box pasted at the far right of new empty lines stays at the far right. Pasting,
typing, undo, inserts and connections keep the view where it is (it only scrolls if the caret
would be out of sight), so in a large diagram you don't lose your place.

**Block selection** is on by default (`▭ Block` at the bottom right): a drag selects a
rectangle, not runs of lines. Shift+Arrows grow a rectangle from the caret, Shift+Home / Shift+End
reach the diagram's left edge / past its right edge, and Shift+click extends. Dragging past an edge
of the editor scrolls it (faster the further out you go), and Shift+Arrows keep the moving corner
in view, so a block can reach parts of the diagram that didn't fit. Alt+drag selects lines the usual way (with block mode off it's the other
way round). Right-click also offers *Select box*, *Select row* and *Select column*.

*Select row* / *Select column* (or, with the keyboard, Shift+End past the longest line from the
left edge, or Shift+Down past the last line from the top) select **whole rows** / **whole
columns**. A mouse drag is always a rectangle, even if it goes past the text, and so is *Select
box*. The status bar says which (`2 rows`, `1 column`, `13×49 block`).
Rows and columns make room while keeping
everything joined up: copy a row that vertical lines run through and paste it, and every one of
them gets a line longer; copy a column that the arrows cross and paste it, and they all stretch.

| | Insert mode | Overwrite mode |
| --- | --- | --- |
| Ctrl+C | copies the block | copies the block |
| Ctrl+X / Delete | removes it: rows are deleted, columns and rectangles pull the text to their right over | blanks it |
| Ctrl+V of copied rows | inserts them above the caret's line | writes them over the lines from the caret's line |
| Ctrl+V of copied columns | inserts them before the caret's column, on every diagram line | writes them over the columns from the caret's column |
| Ctrl+V of a copied rectangle | inserts it as columns at the caret, on consecutive lines | writes it over the text at the caret |
| Ctrl+V with a block selected | replaces the block | replaces the block |

**Dragging a block:** press inside the block selection and drag it where it should go; a
preview shows where it will land, and it stays selected after the drop. Where it lands on empty
space it's just placed; on top of something, OVR writes over it and INS makes room (what's beside
it on those lines moves over). The boxes inside a block selection are all shown selected in the
preview.

**Moving a block:** with a block selected, `Alt+Arrows` (or the ← ↑ ↓ → buttons) move everything
in it one character at a time, and it stays selected so you can keep going. That's how to make
room at the top or left edge: select everything, then move it right and down. Nothing outside
the block moves, except that a line attached to it on the side it moves away from stretches to
follow it, and a line it moves into gets shorter (its arrowhead steps back). If something else
is in the way, OVR writes over it; INS makes room going right or down and refuses left or up.

Right-click → *Paste* pastes where you right-clicked, even inside the block selection. Any other
key or a click drops the block selection. Ordinary text from elsewhere pastes as usual in insert
mode. For example, to put a copy of a box beside it: right-click the box → *Select box*,
Ctrl+C, click just right of its top-right corner, Ctrl+V.

**Draw a box around a block:** select a block, then `+Box+` (or `/Rnd\` for rounded corners, or
right-click → *Draw box around block*). This is how to add a container around boxes and lines
that already exist. In insert mode the box goes around the block without covering anything:
empty space next to the block is used as it is, and only a side with no room gets a new line
(or column) made for it, with the lines and walls crossing it carried through. Labels elsewhere
are never split: a column made through another box's text goes in after the words instead.
Where a line runs into the block (an arrow, or a plain line ending on a wall or `+`), that side
gets one more line or column, so the line still reaches what it reached inside the new box. In
overwrite mode the border is drawn on the block's own edge, over what is there.
Either way, lines crossing the border join it with a `+`.

**Deleting:** the `⌫` button deletes the block selection (blanking it), else the line or box at
the caret; right-click a line or a box for *Delete line* / *Delete box* too. A line is deleted
whole: it is traced along its straight runs, round its corners and through crossings (the other
line stays) to its ends. Where it joined a box, the `+` becomes plain wall again; a container
wall it passed through is mended; where it met another line at a T, that line is left whole.

**Panes:** drag the divider between the editor and the preview to share the width (all the way to
one side gives the other side the whole window); double-click it to reset. It is remembered.

**Right-click** in the editor for connected shapes:

- On a box's wall (or just outside it): add a **Box**, **Rounded box**, **Diamond `{c}`** or
  **Arrow only** on that side, joined by an arrow from a `+` port in the middle of the wall. On a
  corner you get both sides; inside the box, all four. The new shape's placeholder label is
  selected, so just type its name.
- Right and below draw into empty space; if something is there, room is made the same way typing
  does (things beside move over / the lines below move down), and if an arrow already continues
  that way the new shape is spliced into it.
- Left and above only use empty space (at the top/left edge of the diagram, blank rows/columns are
  added). If something is in the way you'll be told how to make room: press Enter above the box,
  or type spaces before it.
- In overwrite mode (`OVR`) none of this room-making happens: the arrow and shape are drawn over
  whatever is there (e.g. over the wall of the box around it, which doesn't grow).
- On empty space: insert a shape right there.
- Cut / Copy / Paste are in the menu too; Shift+right-click opens the browser's own menu.

**Connections** (right-click → *Start connection here*, on a box's wall, on a line or in empty space):

1. On a wall a `+` port goes where you clicked; on a line or empty space nothing changes yet.
2. Click (or right-click → *Connect to here*) where it should end: another box's wall (or just
   next to it, or inside the box), a line, or empty space. While a start is pending the
   right-click menu offers only that and *Cancel connection* (Esc also cancels); a click on
   text, or a route that can't be found, cancels it with a message.

Ends on a line join it: continuing from a line's end keeps it straight (so you can mend a gap
in a line, or extend one after deleting what it pointed to), and meeting a line from the side
makes a `+`. An arrowhead goes on the end only when it ends on a wall or in empty space. To
leave a lone connection point on a wall, just type a `+`.

The line is routed with horizontal and vertical segments, leaving and entering the walls at right
angles, around boxes and text. A click that's a row or two off a straight line (a trackpad isn't
that exact) still gets the straight line: the end slides along its wall onto the start's row (or
column), or, when the end's box doesn't reach that far, the start's connection point slides to
the end's row instead. Where it has to cross a container's wall, or another line, the
crossing becomes a `+`. If the exact end cell can't be reached cleanly, the nearest cell on the
same wall that can is used. Two toolbar toggles set the style for every connection: solid `──` or
dashed `┄┄`; and arrowhead at the end `─▸`, arrowheads at both ends `◂─▸`, or plain line `──`
(click to go round the three). With a line selected (the caret on it, or a click on it in the
preview) the same two buttons show that line's style and change it: solid ↔ dashed, and one
arrowhead → both ends → none → one again (on the end it was on; a line too short for two
arrowheads, each with a cell of line behind it, goes straight to none), and new connections take
that style too. Restyled dashed lines alternate `-=-=` like drawn ones. Everything drawn is plain ditaa: a dashed line alternates `-=-=`
(or `|:|:`), and an arrowhead always has a straight shaft (boxes one character apart have no room
for an arrow, only a plain line; where the start of a two-headed line has no room for one, it gets
the end's arrowhead only, and the status line says so).

Every toolbar button explains itself on hover (nothing pops up over the drawing: errors show
in red in the status line under the editor, other messages in the status line under the preview). Stamp buttons chain: `+Box+` → `──>` → `+Box+` places each new box on the arrow tip.

**Import** (top bar, or drop the file on the editor, or paste it): turns a drawing of boxes and
arrows into ditaa text, replacing the editor text (Ctrl+Z undoes it).

- **SVG** (from this tool, draw.io and other drawing tools): boxes (`rect`, closed paths and
  polygons, ellipses), diamonds become `{c}`, cylinders `{s}`, rounded and dashed boxes keep their
  look, fill colors become color tags, text goes into the box it's in (several lines too; HTML
  text in `foreignObject` as well), lines are read from `line` / `polyline` / `path` (their
  horizontal and vertical pieces) and arrowheads from markers or small filled triangles. Our own
  exported SVGs come back as the same boxes, labels and connections, legend macros included.
- **PNG / JPEG pictures**: boxes (also rounded ones and cylinders), their fill colors, solid and
  dashed lines and arrowheads are found from the pixels. Text in a picture can't be read, so a box
  with writing in it gets a placeholder label (*Box 1*, *Box 2*…) to type over. Shapes other than
  boxes and cylinders (diamonds, slanted shapes) aren't recognised in pictures.

The drawing's positions are mapped onto the character grid in order, keeping its proportions but
always leaving room for each box's label and each line.

Exports: SVG, 2× PNG, and **Export ditaa**, which rewrites the extensions below into plain ditaa
and leaves what is plain ditaa already as it is: inline border arrows move onto their wire, spaced
dashes are filled in, a `v` that isn't under `|` or `:` gets one, `{*}` becomes a `=` in the box's
wall, `c#RRGGBB` the nearest `cRGB`, and a legend macro box shows its text when it fits (its
`# [X] = ...` line is then dropped), and characters in text that ditaa would draw get printable
look-alikes (see *Text* below). The export window lists every change, and what can't be carried
over: a macro that doesn't fit, and legend lines (ditaa prints them as text). A switch at the top
of the window picks **ditaa 0.10** (also right for 0.11) or **ditaa 0.9**; see
[ditaa 0.9](#ditaa-09-the-2009-ditaajar) below.

## Syntax

**Plain ditaa by default**: the preview reads the text the way the ditaa renderer does (Java ditaa
0.10; 0.9 and 0.11 read lines, dashes, arrowheads and colors the same way), so what you see is
what you'll get. In particular:

- `=` and `:` are line characters like `-` and `|`, and a single one makes the whole connected line
  dashed, round its bends too (`====>`, `---=--->` and a column of `:` are all dashed); a lone `=`
  or `:` on its own draws nothing;
- `>`, `<` and `^` are arrowheads wherever they are, even in text; `v` (or `V`) is an arrowhead only
  with `|` or `:` right above it, so a lone `v` between two boxes is just a letter;
- colors are `cRGB` (upper-case hex) and `cRED cGRE cBLU cYEL cPNK cBLK`; tags `{c} {d} {s} {io}
  {mo} {tr} {o}`.

What the editor draws itself is written so that any ditaa reads it: dashed lines alternate `-=-=`,
and an arrowhead always has a straight shaft.

**Studio** mode (the ditaa switch above the preview) also reads this editor's own additions, marked
*(extension)* below; *Export ditaa* turns them into plain ditaa. Choosing the inline-arrow example,
or the `+^+` button, switches to Studio.

- **Boxes**: `+--+` corners, `/--\` and `\--/` rounded corners; `=` or `:` in a wall makes it dashed
  (`{*}` too, an extension).
- **Shapes**: `{c}` decision diamond, `{s}` storage, `{d}` document, `{io}` parallelogram, `{mo}` manual operation (wide side up), `{tr}` trapezoid (narrow side up), `{o}` pill.
- **Decision diamonds** (`{c}`, as in ditaa 0.9+, PlantUML and Asciidoctor Diagram): draw an ordinary box with
  `{c}` inside. Put `+` ports at the centre of each wall and they become the diamond's four vertices, so
  flowchart branches attach there; a wire hitting the wall anywhere else ends on the slanted edge. Give the
  box an odd width and height so the centres fall on a character (the `<Diamond?>` stamp does this, and
  resizing a diamond grows or shrinks it by 2 to keep it that way):

  ```
         +-------+-------+
         |               |    no
  ------>+  Valid? {c}   +------->
         |               |
         +-------+-------+
                 | yes
                 v
  ```
- **Colors**: `cBLU cGRE cYEL cRED cPNK cBLK`, ditaa-style `cRGB` (uppercase hex), and `c#RRGGBB`
  (extension: Export ditaa turns it into the nearest `cRGB`).
- **Wires**: `-` `|` solid, `=` `:` dashed (one dashes the whole connected line), `*` junction dot,
  `< > ^` arrowheads, `v` under `|` or `:`. Extensions: spaced `= = = >` dashes, and arrowheads read
  only where they join a line (so `x > y` in text stays text).
- **Inline border arrows** (extension): an arrowhead can sit directly on a box wall, e.g. `+---^---+`, saving a row.
- **Nested boxes**: a box containing other boxes is a container; its text and wires render normally.
- **Legend macros** (extension): a small box labelled `[D]` expands to the text defined by a legend line:

  ```
  # [D] = Diagram Engine
  ```

  Other lines starting with `#` are comments and are not drawn.

### Text: characters to avoid in labels

ditaa decides what is drawing and what is text one character at a time, so some characters in a
label or note are drawn instead of printed:

| In your text | What ditaa does with it |
| --- | --- |
| `-` `=` `\|` `:` | always part of a line, even inside a word: `client-side` gets a short line through it, `a \| b` a line segment, `ratio: 2` a dash mark |
| `<` `>` `^` | always an arrowhead (`x > y`, `x^2`) |
| `v` `V` | an arrowhead when a `\|` or `:` is directly above it |
| `+` `/` `\` | a corner or junction when they touch a line or another corner |
| `*` | a point marker on a line, or a bullet before text (as is `o`: ` o item`) |
| `cRED`, `cF00`… and `{c}`, `{s}`… | a color code or shape tag inside a box, not printed |

The editor's preview is more forgiving: it shows `client-side` and a `>` in a box's label as text.
So **Export ditaa** does the rest for you: wherever the preview shows one of `-` `=` `|` `:` `<` `>`
`^` `*` as text, the export writes a look-alike that ditaa prints (`‐` `═` `│` `∶` `‹` `›` `ˆ` `∗`,
one character each, so nothing moves), in labels, notes and legend lines, and says how many it
swapped. Where the preview draws one as a line or arrowhead, ditaa will too, so it's left as it is.
If you'd rather choose the wording yourself, write around them (`client side`, `to` or `→`
instead of `->`); any non-ASCII character is printed as it is.

### Which ditaa

The **ditaa** switch above the preview sets which ditaa you're drawing for, from the start, so you
don't find out at export time. It's remembered.

| Mode | The preview | Editing | Export ditaa |
| --- | --- | --- | --- |
| **Studio** | plain ditaa plus the editor's extensions | everything | turns the extensions into plain ditaa |
| **0.10** (default; also 0.11) | exactly what Java ditaa 0.10 draws | as usual | plain ditaa |
| **0.9** | what the 2009 jar draws: colors by its later-tag-wins rule, special shapes only at the top level, gaps where a line crosses a wall, softly rounded corners, left-aligned text | a new shape keeps a blank row / column from other boxes; connections avoid crossing walls and, where they must, are written detached (`--- \| ---`, as 0.9 draws them) | the 0.9 export (below) |

In 0.9 mode a mark next to the switch says ✓, or ⚠ with the number of things 0.9 will draw
differently (hover it for the list: boxes taking a color from a tag inside them, nested special
shapes, lines through walls, boxes without a gap), so you can fix them while drawing.

### ditaa 0.9 (the 2009 DITAA.JAR)

0.9 reads lines, dashes and arrowheads like 0.10 (one `=` or `:` dashes a line: `--=--`, `|:|`), and
all the shapes, `{tr}` included, and colors, including `cFFF`. It differs in how colors reach boxes
and in a few drawing details. Picking **ditaa 0.9** in the Export ditaa window takes care of the
colors and lists the rest:

- **Colors fill every box around them.** A color tag colors the box it's in *and every box that
  encloses it*, applied in reading order (top to bottom, left to right), so the last tag inside a
  box wins: an untagged container takes the color of the last tag inside it, and a container keeps
  its own color only if its tag comes after all of its children's. The 0.9 export moves each
  container's tag to a row below its children (adding a row when there's no room) and gives an
  untagged container with colored boxes inside a `cFFF`, so it stays white. A box nested in a
  colored one, with no tag of its own, stays white.

  ```
  +----------------+        +----------------+
  | A cRED         |        | A              |
  |  +--------+    |   ->   |  +--------+    |
  |  | B cBLU |    |        |  | B cBLU |    |
  |  +--------+    |        |  +--------+    |
  +----------------+        | cRED           |
                            +----------------+
  ```
- **Special shapes only at the top level**: `{s}` `{d}` `{io}` `{c}` `{mo}` `{tr}` `{o}` inside another
  box draw as plain boxes (noted by the export).
- **Lines don't go through walls**: a line crossing a box wall comes out as line, gap, wall, gap,
  line, so a nested box connects only to its siblings. The router avoids crossing walls when there's
  another way, and the export counts the crossings left.
- **Keep boxes apart**: boxes can't overlap, need a blank row or column between them, and two boxes
  sharing a wall get an extra box drawn for that edge (noted by the export).
- **Separate lanes**: routed lines with a `+` at each bend work; keep each route in its own lane, not
  crossing another or running right beside another line or a wall. New connections are routed that
  way (a cell next to a wall or next to a parallel line costs extra).
- Good to know: an arrow can end at free text; every box is drawn slightly rounded (`+` and `/` `\`
  corners look the same); text is left-aligned; a `+` on a straight line draws like the line.

## Layout

```
text-diagram.html  single-file build for end users (generated, committed)
index.html         UI shell for development (Tailwind via CDN)
src/engine.js      parser, SVG renderer, legacy exporter, 2D grid editor (no DOM; runs in Node)
src/import.js      import: SVG and pictures of boxes and arrows -> ditaa text (no DOM; runs in Node)
src/app.js         UI controller and preset diagrams
build.js           inlines src/ and compiled Tailwind CSS into text-diagram.html
test/fixtures/     an SVG from another tool, and a tiny rasterizer for picture-import tests
test/              node:test suite
```

## Development

Edit `index.html` and `src/`, open `index.html` to try changes, then rebuild the single file:

```bash
npm install
npm run build
npm test
```

`test/ui.test.js` also drives `text-diagram.html` in a headless Chromium (right-click
mapping, inserts, paste) when Playwright is installed, and is skipped otherwise.

The tests fail if `text-diagram.html` is out of date with the sources, so always rebuild and
commit it with your changes. Requires Node 18+; the only (dev) dependency is Tailwind CSS.
