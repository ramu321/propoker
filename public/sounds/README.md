# Table sounds

The bundled clips come from **Casino Audio by Kenney** (www.kenney.nl), released under
CC0 / public domain. See `LICENSE-kenney-casino-audio.txt`. They were trimmed, volume-matched
and converted to MP3; the flop, all-in and win sounds are layered from several clips.
`check` and `yourTurn` use built-in synthesized sounds.

## Changing sounds

Drop audio files here and list them in `sounds.json`. A list of files plays a random one
each time (e.g. `"call": ["call-1.mp3", "call-2.mp3"]`). Any event left as `null` uses the
built-in synthesized sound, so you can add files one at a time.

```json
{
  "raise": "raise.mp3",
  "fold": "fold.mp3",
  "flop": "flop.mp3"
}
```

Supported formats: `.mp3` (recommended), `.wav`, `.ogg`, `.m4a`. Keep each clip short
(under ~1.5 s) and small (under ~100 KB) so it loads quickly on phones.

## Events

| Key        | When it plays                         | Soundsnap search ideas                     |
|------------|---------------------------------------|--------------------------------------------|
| `deal`     | New hand dealt                        | "cards deal", "card shuffle"               |
| `blind`    | Blinds posted                         | "poker chip single", "chip drop"           |
| `check`    | Check                                 | "table knock", "knock wood"                |
| `call`     | Call                                  | "poker chips toss", "chips small stack"    |
| `bet`      | First bet on a street                 | "poker chips bet"                          |
| `raise`    | Raise                                 | "poker chips stack", "chips push"          |
| `reraise`  | Re-raise (3-bet and beyond)           | "poker chips large stack", "chips slide"   |
| `allin`    | All-in                                | "poker chips all in", "chips pile push"    |
| `fold`     | Fold                                  | "cards slide", "card toss table"           |
| `flop`     | Flop dealt (3 cards)                  | "cards flip multiple", "card deal three"   |
| `turn`     | Turn dealt                            | "card flip single"                         |
| `river`    | River dealt                           | "card flip single" (a different take)      |
| `show`     | Cards shown at showdown               | "card flip"                                |
| `win`      | Someone wins the pot                  | "chips collect", "casino win"              |
| `yourTurn` | It becomes your turn                  | "notification soft", "bell ding"           |

Voice callouts ("Raise!", "Flop!" …) are separate and can be switched off in the 🔊 menu.

## Licensing

The Kenney clips are CC0 and can be shared freely. Files from paid libraries such as Soundsnap are licensed for use **inside** your app, but
their license does not allow redistributing the raw files. Keep this GitHub repository
**private** if you commit licensed sounds here.
