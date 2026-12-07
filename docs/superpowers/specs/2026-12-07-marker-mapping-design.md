# Marker mapping — design

Date: 2026-12-07. Status: draft for the owner's review.

## Intent

Camera mapping (filming the lights' coded flashes from a few spots, then working out where every
light is) exists but has never produced positions the owner could use. Reading the lights works: on
2026-11-30 each filmed spot decoded 100–200 lights. What fails is **working out where the phone
stood**. Today that comes from the porch lights, whose positions are model-based guesses and which
lie almost in one plane.

The owner wants a method that is reliable. The idea: put a handful of **markers** at places whose
positions are known from the house scans, and place the phone from those instead of from guessed
lights. The markers are **bare LEDs on coin cells** (red, green, blue, yellow, white), always on,
which the owner sets out where the app says.

## Goals

- A filmed spot is placed from the markers alone. No run has to be "trusted" first, so every string,
  the porch included, can be measured.
- **Markers-first capture** (owner's idea): with every string dark, the phone first finds the
  markers and shows how many it found. Only then does the flashing start.
- The app says **where each marker goes**, in words and in the 3D view. Wherever possible a marker
  sits on something already in the scans (top of the mailbox post, tops of the handrail posts, a
  raised-bed corner), so no tape measure is needed. Lawn markers are given as distances from such
  things.
- Which dot is which marker is worked out **automatically**. Colour helps; tapping is the fallback.
- Every spot ends in one of two clear states: placed, with a stated accuracy, or not placed, with
  the reason in plain words (too few markers in view, phone moved, markers don't fit).

## Non-goals

- Markers on a controller (the two flood lights, spare pixels). The owner chose battery LEDs only.
- Changes to the coded flash sequence or its decoder, beyond what the marker steps need.
- A full marker editor. A list with a position per marker is enough; Claude sets the positions from
  the scans.
- Mapping in daylight.

## Anti-goals

- **Saving wrong positions quietly.** When the app isn't sure (ambiguous match, poor fit, phone
  moved), it must refuse or flag the spot. A spot thrown away costs two minutes; a wrong layout
  costs the owner's trust in the whole feature.
- Extra work per spot that grows with the number of markers.

## Constraints

- iPhone Safari: exposure and focus can't be locked, video is 30 fps, 1080p. In the dark the camera
  raises its exposure, so a lit LED tends to burn out to white in the middle; its colour survives
  mostly in the fringe.
- The decoder and the saved footage are greyscale today. Colour is only needed for the marker step.
- The phone must not move between finding the markers and the end of the flashing (about a minute).
  It needs a tripod or something to lean on.
- Bare LEDs shine in a narrow cone. Each marker needs to be seen from every filming spot, so it
  must be diffused (a blob of hot glue, tape, a ping-pong ball) or the owner will lose markers from
  some spots.
- The yard controller's Wi-Fi is weak (extender planned). The flashes must arrive on time for the
  yard strings to decode; that is separate from this work but will limit yard results until fixed.
- Positions come from the scans in `~/scans` (world frame: x across, y up, z to the street, metres).

## Approaches

1. **Battery LEDs only, markers-first, automatic matching (chosen).** Nothing to wire. Risk: a
   wrong match when few markers are in view. Handled by a lopsided marker layout, colour, a
   required margin between the best and second-best match, and a check against the decoded lights.
2. **Markers on the controller.** They would flash their own codes, so identity is certain. Needs
   spare addressable lights and cables across the yard. Not chosen: the owner has neither to hand.
3. **Both: two coded floods plus battery LEDs.** The floods would pin two identities. Dropped
   because the owner prefers one kind of marker and expects a better result without the floods.

## How it works

### Markers

A marker has an id, a name, a colour, a position, a note on where to put it, and whether it is set
out. The list is saved on the server with the other mapping data and survives layout changes.

About eight markers. Proposed places, to be fixed from the scans when built:

- top of the mailbox post
- top of the handrail's upper post, and of its lower post
- a front corner of the raised bed
- the foot of the big tree, street side
- top of a porch-stair post
- two on the lawn or walk, given as distances from the above

Markers are **raised, not on the ground**: the yard drops about 2 m to the sidewalk, so from down
there a marker lying on the upper lawn is hidden by the edge of the slope. Lawn markers go on a
stake or stick.

They are deliberately spread in all three directions (left to right, house to street, and in height:
the yard drops about 2 m to the sidewalk) and laid out lopsided, so no two matches look alike.
Same-coloured markers are kept far apart.

### Where to film from

The markers are spread over the whole yard, so they can only be in one picture from well back: the
sidewalk or beyond (8–10 m from the porch), with the 0.5× lens. From mid-yard, 3–5 m out as the
earlier guidance said, most markers are beside or behind the phone. Marker mapping is therefore
filmed from the sidewalk line and further, from spots spread left to right. At 9 m one picture pixel
is about 1.3 cm, which is enough for the 5 cm target.

When the marker places are fixed, a visibility check against the scans confirms that each proposed
filming spot sees at least five markers; the marker set is changed until it does. The app shows the
suggested spots in the 3D view.

Whether the owner can film from the far side of the street is an open question for the owner. If
only the sidewalk is available, the set is chosen for that.

### Filming a spot

1. **Find markers.** The server holds every light dark. The phone averages about a second of
   colour frames and picks out small steady bright dots. It shows them on the picture, coloured,
   with a count ("6 of 8 markers").
2. **Match.** The app works out which dot is which marker (below). If it can't, it says why and
   offers tapping: tap a dot, pick the marker.
3. **Flash.** The coded sequence runs as it does today. The markers stay lit; they are part of the
   background the decoder already subtracts.
4. **Check.** In the dark slot at the end, the markers are found again. If they have shifted by
   more than a few picture pixels, the spot is rejected: "the phone moved".

A spot needs at least five markers in view. Other steady lights in the picture (a street lamp, a
window, a neighbour's lights, reflections) are expected and are left unmatched.

### Matching and placing the phone

For the dots and the marker list, try the assignments that colour allows; for each, solve the
phone's position, direction and field of view, and score it by how closely the markers land on
their dots. Accept the best when its error is small **and** it beats the runner-up clearly. Then
confirm it against the decoded lights: lights already placed in the layout should land roughly
where the layout says (roughly, since those positions are what is being corrected).

Views filmed with the same camera share one field of view, as now.

### Solving the lights

With two or more placed spots, lights seen from two or more of them are triangulated, as now. New:
a **joint refinement** then adjusts all the phone positions and all those lights together, holding
the markers fixed. This spreads the error instead of leaving it in whichever spot was placed worst.
Runs are then filled in along the wire as now.

Spots without markers keep working the old way (placed from trusted runs).

### Review

The review screen gains, per spot: markers matched, fit error, and whether the phone-moved check
passed. Per marker: how far its dot sits from where the solution expects it across all spots, so a
marker set down in the wrong place stands out.

## Order of work

1. **Night trial on real footage first.** Before building the flow: set out a few markers, record
   colour footage of them with the strings dark, and check that dots can be found and their colours
   read on this phone. Nothing existing can record this (the app's recorder is greyscale, and the
   iPhone's own Camera app exposes differently from Safari), so the first thing built is a small
   colour-capture page in the app. If colours can't be read, matching would rest on geometry alone
   and would often fall back to tapping; in that case the work comes back to the owner before the
   matching is built.

   The pieces that don't depend on colour (marker list, placement guide, simulator) are built
   meanwhile.
2. Marker list, placement guide in the 3D view.
3. Find, match, check in the capture flow.
4. Solver: place from markers, joint refinement, review numbers.

## Success

- On a night with eight markers out, at least four of five filmed spots are placed without tapping.
- Porch lights measured this way agree with the scans' porch posts and roof edge to about 5 cm.
- Filming again on another night gives the same positions to within about 5 cm.
- No spot is ever saved as placed when its markers were matched wrongly (tested with simulated
  views, including missing markers and extra steady lights).

## Left to the builder

- How dots are detected and how colour is read from a burnt-out dot.
- The search over assignments, the error and margin thresholds.
- Where the marker list is stored and the shape of its API.
- The form of the joint refinement.
- Simulator support for markers, so all of this is tested without a night in the yard.

## Calls made by Claude (not decided by the owner)

- About eight markers, five needed per spot.
- Joint refinement is part of this work rather than a later step.
- The phone-moved check rejects a spot instead of trying to correct for the movement.
- Markers on scan features in preference to tape-measured lawn positions.
- A night trial comes before the matching is built; if colour can't be read, back to the owner.
- Filming from the sidewalk or further with the 0.5× lens; markers raised off the ground.
