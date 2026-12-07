# Marker mapping — design

Date: 2026-12-07. Status: second draft for the owner's review (filming from inside the yard; its
own phone page).

## Intent

Camera mapping (filming the lights' coded flashes from a few spots, then working out where every
light is) exists but has never produced positions the owner could use. Reading the lights works: on
2026-11-30 each filmed spot decoded 100–200 lights. What fails is **working out where the phone
stood**. Today that comes from the porch lights, whose positions are model-based guesses and which
lie almost in one plane.

The owner wants a method that is reliable. The idea: put **markers** at places whose positions are
known from the house scans. The markers are **bare LEDs on coin cells** (red, green, blue, white;
the owner dropped yellow on 2026-12-07 as too weak), always on, which the owner sets out where the app says. The owner also wants mapping on
**its own phone-friendly page**, `xmas.weiss-audio.com/mapping`, apart from the main lights site.

## Goals

- No run has to be "trusted" first, so every string, the porch included, can be measured.
- Works when filming **from inside the yard**, 3–5 m from the lights, where one picture shows only
  part of the yard.
- **Markers-first capture** (owner's idea): with every string dark, the phone first finds the
  markers in view and shows them. Only then does the flashing start.
- The app says **where each marker goes**, in words and on a picture of the yard. Wherever possible
  a marker sits on something already in the scans, so no tape measure is needed.
- The owner never has to say which dot is which marker in the normal case.
- Every filming session ends in a clear state: solved, with a stated accuracy, or not solved, with
  the reason in plain words and what to film next.
- A page at `/mapping` built for a phone held in one hand in the dark, that walks through the job
  step by step.

## Non-goals

- Markers on a controller (the two flood lights, spare pixels). The owner chose battery LEDs only.
- Changes to the coded flash sequence or its decoder, beyond what the marker steps need.
- A full marker editor. A list with a position per marker is enough; Claude sets the positions from
  the scans.
- Mapping in daylight.
- Removing the existing map screen in the main app in this work (it can go once `/mapping` has
  replaced it in use).

## Anti-goals

- **Saving wrong positions quietly.** When the app isn't sure, it must refuse or flag. A spot thrown
  away costs two minutes; a wrong layout costs the owner's trust in the whole feature.
- Needing twenty markers. The owner will make them if that is what it takes, but would rather not.

## Constraints

- **Where the owner can film from:** only inside the yard. From the far side of the street a tree
  is in the way; the sidewalk is about 2 m below the lawn and sees little.
- iPhone Safari: exposure and focus can't be locked, video is 30 fps, 1080p. In the dark the camera
  raises its exposure, so a lit LED tends to burn out to white in the middle; its colour survives
  mostly in the fringe.
- The decoder and the saved footage are greyscale today. Colour is only needed for the marker step.
- The phone must not move during one spot's filming (about a minute). It needs a tripod or
  something to lean on.
- Bare LEDs shine in a narrow cone. Each marker must be diffused (a blob of hot glue, tape, a
  ping-pong ball) so it is seen from several directions.
- The camera needs HTTPS; `xmas.weiss-audio.com` has it, behind the owner's login.
- The yard controller's Wi-Fi is weak (extender planned). The flashes must arrive on time for the
  yard strings to decode; separate from this work, but it limits yard results until fixed.
- Positions come from the scans in `~/scans` (world frame: x across, y up, z to the street, metres).

## Approaches

1. **Each spot placed from the markers it sees.** Simple, but every picture must hold five or more
   markers. From inside the yard that means markers everywhere: around twenty. Not chosen.
2. **The lights tie the spots together; the markers pin the result to the yard (chosen).** The coded
   lights are certain matches between pictures: two spots that see some of the same lights can be
   placed relative to each other from those lights alone, without knowing where anything is. Chain
   the spots, and the whole set of spots and lights comes out as one rigid shape of unknown size
   and position. The markers, found the same way in three dimensions, then fix its size, position
   and direction. A picture needs no particular number of markers; each marker only has to be seen
   from two spots. About ten markers do the job.
3. **Markers on the controller** (floods, spare pixels) in place of battery LEDs. Certain identity,
   but needs spare lights and cables. Not chosen by the owner.

Approach 2 is more solver work than 1, and it is what makes close-range filming and a small number
of markers possible.

## How it works

### Markers

A marker has an id, a name, a colour, a position, a note on where to put it, and whether it is set
out. The list is saved on the server with the other mapping data and survives layout changes.

About ten, in three areas, at least three per area so each area is pinned even if the pictures
don't chain to the next one:

- **Porch and bushes:** porch-stair post tops, a porch rail post, a raised-bed corner.
- **Tree:** the foot of the tree, the raised bed's left corner, one on a stake.
- **Mailbox and handrail:** top of the mailbox post, tops of the handrail's upper and lower posts.

Exact places are fixed from the scans when built. Within an area the markers are spread in all
three directions and never in a line. Lawn markers go on a stake, off the ground.

### Filming a spot

1. **Find markers.** The server holds every light dark. The phone averages about a second of
   colour frames, picks out small steady bright dots and shows them on the picture, coloured.
   Other steady lights (a street lamp, a window, a neighbour's lights) may be picked up too; they
   are sorted out later and do no harm.
2. **Flash.** The coded sequence runs as it does today. The markers stay lit; they are part of the
   background the decoder already subtracts.
3. **Check.** In the dark slot at the end, the dots are found again. If they have shifted by more
   than a few picture pixels, the spot is rejected: "the phone moved".
4. **Tell.** The page says what this spot added: lights read, lights now seen from two spots,
   whether it connects to the spots filmed before.

### Asking about a dot

Owner's request (2026-12-07): when the app can't tell whether a dot is a marker (a lit window the
size of a dot, a dot that fits no marker's place), it **shows the owner that dot and asks**: a
close-up of the dot with "Is this one of your markers?" and Yes / No. A "no" is remembered for that
spot and the dot is left out. This is asked only for dots in doubt, never for every dot.

### Solving

1. **Pairs.** For two spots that share enough decoded lights, work out how the phone moved between
   them from those lights.
2. **Chain.** Build up spots and lights into one shape, then adjust all phone positions, the lens
   (field of view and distortion, shared by spots filmed with the same camera) and all light
   positions together.
3. **Markers in 3D.** Steady dots that line up between spots are triangulated like lights.
4. **Pin.** Match the triangulated dots to the marker list by their arrangement in space (colour as
   a hint) and fit size, position and direction. Accept only when the fit is close and clearly
   better than any other match. With the match made, adjust everything once more with the markers
   held at their known places.
5. **Fill.** Runs are filled in along the wire between measured lights, as now.

If the spots fall into groups that share no lights, each group is pinned by its own markers. A group
with fewer than three matched markers is reported as not placed, with what would fix it ("film one
more spot that shows both the tree and the bushes").

The current layout is not used to place anything. It is used only as a sanity check at the end
(the result should look roughly like it) and to fill in lights that were never seen.

### The mapping page

Its own page at `/mapping`, served by the same server and login. Phone first: one column, large
buttons, dark, nothing from the main app's panels. Three steps, each one screen:

```
┌──────────────────────────┐   ┌──────────────────────────┐   ┌──────────────────────────┐
│ 1 Markers   2 Film  3 Result│ │ 1 Markers  2 Film  3 Result│ │ 1 Markers  2 Film  3 Result│
│                          │   │ ┌──────────────────────┐ │   │                          │
│ [picture of the yard     │   │ │                      │ │   │  Solved: 5 of 5 spots    │
│  with numbered dots]     │   │ │   camera picture     │ │   │  2,410 of 2,900 lights   │
│                          │   │ │   ● ● marker dots    │ │   │  Accuracy about 3 cm     │
│ ☑ 1 red   mailbox post   │   │ │                      │ │   │                          │
│ ☑ 2 green handrail, top  │   │ └──────────────────────┘ │   │  Markers: 9 of 10 fit    │
│ ☐ 3 blue  handrail, foot │   │ Spot 3 · 4 markers seen  │   │  ⚠ marker 7 is 30 cm off │
│ ☐ 4 white bed corner     │   │ Lights from 2 spots: 61% │   │                          │
│ ...                      │   │                          │   │  [ See it in 3D ]        │
│                          │   │ [        Start        ]  │   │  [ Save to the layout ]  │
│ [       Next: film     ] │   │ [ Done filming ]         │   │  [ Film more ]           │
└──────────────────────────┘   └──────────────────────────┘   └──────────────────────────┘
```

- **Markers:** the list, each with its colour and where it goes, ticked off as it is set out; a
  picture of the yard showing them.
- **Film:** the camera with the found dots drawn on it, one Start button, and after each spot what
  it added and what is still thin. Camera choice (0.5× by default) and the other settings sit
  behind one small button.
- **Result:** what was solved and how well, anything suspicious (a marker that doesn't fit, a group
  not placed), a 3D look, and Save. Saving replaces the measured runs' positions in the layout; the
  layout before is kept so it can be undone.

The existing decode, capture and solve code is reused; the page is a new front to it.

## Order of work

1. **Night trial on real footage first.** Nothing existing can record colour (the app's recorder is
   greyscale, and the iPhone's own Camera app exposes differently from Safari), so the first thing
   built is the `/mapping` page's shell with a colour-capture step. The owner films a few markers
   with the strings dark. This shows whether dots can be found and how well their colours read.
   Colour matters much less under the chosen approach (matching is done in 3D by arrangement), so a
   poor result changes thresholds, not the plan.
2. **Solver, on the footage already saved.** Pairs, chain and joint adjustment can be built and
   tested against the twelve spots filmed on 2026-11-30 and the simulator before any new night out.
3. Marker list and the Markers step.
4. Film step: find, flash, check, tell.
5. Pin to markers, Result step, save.

## Success

- A night with about ten markers out and five or six spots filmed from inside the yard ends with
  every area solved, without tapping to identify anything.
- Porch lights measured this way agree with the scans' porch posts and roof edge to about 5 cm.
- Filming again on another night gives the same positions to within about 5 cm.
- Nothing is ever saved as solved when the markers were matched wrongly (tested with simulated
  views, including missing markers, extra steady lights and a marker set down in the wrong place).
- The whole job can be done from `/mapping` on the phone, one-handed.

## Left to the builder

- How dots are detected and how colour is read from a burnt-out dot.
- The two-spot geometry, the order of chaining, the form of the joint adjustment.
- The 3D matching of dots to markers and its thresholds.
- Where the marker list is stored and the shape of its API; how `/mapping` is routed and built.
- Simulator support for markers and for chained spots, so this is tested without a night outside.

## Calls made by Claude (not decided by the owner)

- Approach 2 (lights tie spots together, markers pin) over many markers.
- About ten markers in three areas, three or more per area.
- The phone-moved check rejects a spot instead of trying to correct for the movement.
- Markers on scan features in preference to tape-measured lawn positions; lawn markers on stakes.
- A night trial of colour capture first; the solver is built on saved footage in the meantime.
- The three-step shape of the `/mapping` page.
- The old map screen stays until `/mapping` has replaced it in use.
