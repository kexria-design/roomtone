"""Generate the recorded ambience sounds with ElevenLabs and list them for the app.

    set ELEVENLABS_API_KEY=...        (PowerShell: $env:ELEVENLABS_API_KEY = "...")
    python tools/make_ambience.py --list       show what would be generated
    python tools/make_ambience.py              generate the missing ones (uses ElevenLabs credits)
    python tools/make_ambience.py cheer --again    redo one

The key is read from the environment only and never written anywhere. Existing files are kept, so a stopped run resumes.
"""
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "app" / "ambience"
URL = "https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128"
CROWDS, HITS, PLACES = "Crowds", "Crowd hits", "Places"
NO_MUSIC = " Natural field recording, stereo, steady level. No music, no beat, no melody."

# id, group, name, note, kind, seconds, prompt
SOUNDS = [
    ("club-crowd", CROWDS, "Nightclub crowd", "Talking, laughing, shouting over nothing", "loop", 30,
     "Packed nightclub crowd ambience, hundreds of people talking loudly, laughing and shouting to each other, glasses clinking, indistinct voices in a dark low-ceilinged room."),
    ("dancefloor", CROWDS, "Dancefloor", "Whoops, shuffling feet, hype", "loop", 30,
     "Excited people on a packed dancefloor, constant whoops, shouts, shuffling feet and clothes rustling, close and energetic, indoor club."),
    ("cheering", CROWDS, "People cheering", "A crowd that does not calm down", "loop", 30,
     "Large excited concert crowd cheering, screaming and whistling continuously, sustained energy, indoor arena."),
    ("festival-field", CROWDS, "Festival field", "Wide outdoor crowd", "loop", 30,
     "Huge outdoor festival crowd between sets, distant cheers, chatter all around, open air, night."),
    ("house-party", CROWDS, "House party", "Living room full of friends", "loop", 30,
     "House party chatter in a living room, young people talking and laughing, cans opening, door closing, indistinct voices."),
    ("bar-chatter", CROWDS, "Bar chatter", "Low talk, glasses, ice", "loop", 30,
     "Cosy late night bar, low conversation murmur, glasses clinking, ice in a shaker, indistinct voices."),
    ("cheer", HITS, "Big cheer", "The drop lands", "hit", 6,
     "A big nightclub crowd suddenly erupts in a huge cheer and screams, then settles. No music."),
    ("applause", HITS, "Applause", "Clapping and whistles", "hit", 7,
     "Enthusiastic applause with whistles from a few hundred people in a concert hall, fading out. No music."),
    ("crowd-ayy", HITS, "Crowd shout", "One loud hey, together", "hit", 2.5,
     "A club crowd shouts one loud 'HEY!' together in unison, short. No music."),
    ("lighter", HITS, "Lighter flick", "Click, flame, exhale", "hit", 3,
     "Close recording of a lighter flicking open and lighting, then a slow exhale. No music."),
    ("night-drive", PLACES, "Night drive", "Inside a car on wet roads", "loop", 30,
     "Inside a car driving at night on a wet motorway, tyre noise, occasional passing cars, soft wiper."),
    ("night-train", PLACES, "Night train", "Rails and carriage hum", "loop", 30,
     "Inside an almost empty train carriage at night, rhythmic rails, low hum, slight rattles."),
    ("outside-club", PLACES, "Smoking area", "Voices outside a venue", "loop", 30,
     "Smoking area outside a venue at night, groups of people chatting and laughing, distant street traffic, a door opening now and then."),
]


def generate(key, sound):
    sound_id, _, _, _, kind, seconds, prompt = sound
    body = {"text": prompt + (NO_MUSIC if kind == "loop" else ""), "duration_seconds": seconds, "prompt_influence": 0.5,
            "loop": kind == "loop", "model_id": "eleven_text_to_sound_v2"}
    request = urllib.request.Request(URL, json.dumps(body).encode(), {"xi-api-key": key, "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=180) as reply:
        audio = reply.read()
    if not (audio[:3] == b"ID3" or audio[:1] == b"\xff"):
        raise ValueError("The reply was not an MP3 file")
    part = OUT / f"{sound_id}.part"
    part.write_bytes(audio)
    part.replace(OUT / f"{sound_id}.mp3")


def write_index():
    rows = [{"id": i, "group": g, "name": n, "note": t, "kind": k, "file": f"{i}.mp3"}
            for i, g, n, t, k, *_ in SOUNDS if (OUT / f"{i}.mp3").exists()]
    (OUT / "index.js").write_text("// Written by tools/make_ambience.py\nwindow.AMBIENCE_FILES = "
                                  + json.dumps(rows, indent=2) + "\n", encoding="utf-8", newline="\n")
    return len(rows)


def main():
    args = sys.argv[1:]
    again, names = "--again" in args, [a for a in args if not a.startswith("--")]
    unknown = set(names) - {s[0] for s in SOUNDS}
    if unknown:
        sys.exit("Unknown sound: " + ", ".join(sorted(unknown)))
    OUT.mkdir(exist_ok=True)
    todo = [s for s in SOUNDS if (not names or s[0] in names) and (again or not (OUT / f"{s[0]}.mp3").exists())]
    if "--list" in args or "--index" in args:
        if "--list" in args:
            for s in todo:
                print(f"{s[0]:16}{s[5]:5} s  {s[2]}")
            print(f"{len(todo)} to generate, {sum(s[5] for s in todo):g} seconds of audio")
        return write_index()
    key = os.environ.get("ELEVENLABS_API_KEY")
    if not key:
        sys.exit("Set ELEVENLABS_API_KEY first")
    for sound in todo:
        try:
            generate(key, sound)
            print("made", sound[0], flush=True)
        except urllib.error.HTTPError as error:
            write_index()
            sys.exit(f"{sound[0]}: ElevenLabs answered {error.code}. {error.read().decode(errors='replace')[:300]}")
    print(write_index(), "recorded sounds in the app. Rebuild with: python android/build.py")


if __name__ == "__main__":
    main()
