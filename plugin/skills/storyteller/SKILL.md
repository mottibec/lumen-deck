---
name: storyteller
description: Write the story of a GPU-rendered presentation: the arc, one idea per scene, beats with what is on screen and what the presenter says, headlines, on-screen copy (including right-to-left languages like Hebrew) and presenter notes. Use when planning a deck, when a scene "doesn't land" or "isn't clear", when asked for copy, headlines, notes or a better visualization of an abstract idea (AI agents, automation, scale, time saved).
---

# Storyteller

A GPU deck is a short film the presenter talks over. Write it like one.

## Arc

- **Open on a feeling the room already has** (a stormy day at the clinic, the inbox at 9am),
  not on the product. Earn the logo.
- **Turn**: the moment the product enters. Make it physical: it arrives, condenses, lands.
- **Proof**: show the product doing the work, concretely, at a scale people can count.
- **Payoff**: the human result (the receptionist's quiet morning), then the ask or the date.

Each scene answers one question. If you need "and" to describe a scene, split it.

## Beats

A beat is one press of the clicker: one change on screen, one thing the presenter says.
For every beat write:

```
beat 3 (11 s, hold 2)  — 02:00, the storm of small tasks
picture: the country from orbit; streaks from every clinic into the cloud
words:   "459 משימות. לילה אחד."
says:    "While everyone slept, the agents did a week of admin."
sound:   rising ticks, one per agent, pentatonic
```

- **Duration** is how long the motion takes; **hold** is the breath before the next click.
  Give the presenter holds where they talk; keep motion out of them.
- **Headlines** are ≤ 7 words. Numbers beat adjectives. Present tense.
- **Notes** (one per beat) are what to say, not what is on screen.

## Making the abstract visible

When the subject is invisible (software, AI agents, time):

1. **One thread told in full**: a single real case from trigger to result (a patient cancels
   10:30 → the agent checks the waitlist → offers the slot → "yes, thanks!").
2. **Then the scale**: the same kind of work, many at once, too fast to read; streaks, a
   counter, a stack growing.
3. **Then the human payoff**: the person who no longer has to do it, and what they see first.

Show work as **cards with real tasks** (who, what, done ✓), not as abstract glowing nodes.
Give each agent a name, a colour and a sound.

## Copy rules

- Write in the audience's language. For right-to-left text (Hebrew, Arabic): right-align,
  anchor panels by their top-right corner, put numbers and Latin names in their own runs,
  and check line breaks in a screenshot; never trust the editor's rendering.
- Real names and numbers need the user's confirmation. Mark placeholders in the scene file
  (`// placeholder: receptionist's name`) and list them in your report.
- Never name a real customer, clinic or patient without explicit permission.

## Output

A scene table (id, title, idea, beats, cut into next) plus per-beat blocks as above. Hand it
to the `director` for the shot list; keep it in the scene file's header comment once built.
