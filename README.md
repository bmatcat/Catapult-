# 🏰 Castle Siege — a multiplayer catapult game for the classroom

Students join a room from their own phone, tablet or laptop. Each student picks a siege engine and has a castle on a shared battlefield. They adjust **angle** and **power** to hit and destroy each other's castles. The **wind changes every 12–22 seconds**, and hills sit between the castles, so students have to keep re-calibrating. The last castle standing wins.

## How a match works

1. The teacher clicks **Create a new room** and gets a 4-letter code to put on the board.
2. Students open the game's web address, type their name and the code, and click **Join room**.
3. Each student **chooses a siege engine** (they can pick a different one each match). The teacher can choose **Spectate** to watch on the projector.
4. The host clicks **Start match**. After a 3-second countdown, everyone fires at will.
5. Each castle has 100 HP and takes several hits to destroy. When a castle falls and leaves a gap, **the armies march closer**: the surviving castles move together on a new map, so every catapult can reach its neighbours again (and everyone has to recalibrate).
6. When only one castle is left, or the time runs out, the results table shows each player's damage and accuracy. The host clicks **Back to lobby** for a rematch.

Up to **8 castles** fit on one battlefield, and there's no limit on spectators. For a class of 30, create 4–5 rooms, or run a tournament.

## The siege engines

| Engine | Range | Reload | Damage | Accuracy | Wind | Notes |
|---|---|---|---|---|---|---|
| **Trebuchet** | Longest | 7 s (slow) | 30 | Good | Full effect | Destroys a castle in 4 hits |
| **Mangonel** | Medium | 4 s | 18 | Fair | Full effect | All-rounder |
| **Onager** | Short | 2.2 s (fast) | 11 | Wobbly | Extra effect | Keeps up pressure |
| **Ballista** | Long, flat | 3.2 s | 10 | Excellent | Barely affected | Max angle 35°, so hills can block it |

Every number is in [`public/shared.js`](public/shared.js), so you can rebalance the engines or add new ones there.

## Help for calibrating (the learning part)

- **Distance markers** along the ground show how far (in metres) each spot is from *your* castle.
- Your last 3 shots stay on screen as dotted arcs labelled with the **angle and power** you used.
- A shot that misses tells you how far off it was, e.g. **"23 m short"** or **"40 m long"**.
- The wind indicator and the flags on each castle show which way the wind blows and how hard.
- A near-miss (splash damage) still does some damage. A direct hit does full damage.

Ideas for class discussion: Why does 45° go furthest? Why does the ballista care less about wind? Is it better to have a fast reload or high damage?

## Controls

The game is designed for **laptops** with a keyboard and mouse. It also works on tablets and phones.

| Keys / mouse | What it does |
|---|---|
| <kbd>↑</kbd> <kbd>↓</kbd> or <kbd>W</kbd> <kbd>S</kbd> | Angle up / down |
| <kbd>→</kbd> <kbd>←</kbd> or <kbd>D</kbd> <kbd>A</kbd> | Power up / down |
| hold <kbd>Shift</kbd> | Change by 5 instead of 1 |
| <kbd>F</kbd> | Flip aim left / right |
| <kbd>Space</kbd> | Fire! |
| Drag your own catapult | Aim with the mouse (then press Space) |
| Click the angle / power numbers | Type an exact value, e.g. 47° and 73% |
| Drag the sky, scroll wheel | Look around, zoom |
| <kbd>C</kbd> / <kbd>V</kbd> | Jump to my castle / view the whole battlefield |
| <kbd>M</kbd> | Sound on / off |
| <kbd>H</kbd> | Show the controls in-game |

The buttons in the top-right corner also go full screen (⛶) and turn sound on or off (🔊).

On a laptop, a **"Your shots" log** in the top-right lists every shot with its angle, power, the wind at the time and the result (e.g. "40 m short" or "Hit -18"). Students can use it to work out their next adjustment.

### Sound

The game has sound effects for each catapult's launch, impacts, crumbling castles, wind changes, the countdown, a "reloaded" click, and a fanfare at the end. They're generated in the browser, so there are no audio files. Sounds from far-away castles are quieter. With 30 laptops in one room, you may want students to use headphones, or press <kbd>M</kbd> to mute (the setting is remembered).

When you update the game, every open page reloads itself onto the new version. The update restarts the server, which ends any matches in progress, so update outside lesson time. If a student opens the game in a second tab, the first tab says so and offers a **Play in this tab** button.

If a student's device sleeps or they refresh the page, they rejoin automatically and get their own castle back.

**Practice bots:** the host can add bots in the lobby. Bots also calibrate: they learn from each miss. Use them to test the game alone or to fill a small match.

---

## Running it

The game is a small Node.js server (Express + Socket.IO). The server runs all the physics, so everyone sees the same thing and nobody can cheat by editing the page.

### Option A — on your own computer, on the school Wi-Fi (quickest)

1. Install [Node.js](https://nodejs.org) (version 18 or newer).
2. In this folder, run:
   ```bash
   npm install
   npm start
   ```
3. Find your computer's local IP address (e.g. `192.168.1.23`). Students go to `http://192.168.1.23:3000`.

> Some school networks block devices from talking to each other. If students can't connect, use Option B.

### Option B — free online hosting (students can play from anywhere)

Any host that runs Node.js and supports WebSockets will work. For example, on **[Render](https://render.com)**:

1. Create a free account and click **New → Web Service**.
2. Connect this GitHub repository.
3. Build command: `npm install` · Start command: `npm start`
4. Deploy. You'll get an address like `https://castle-siege.onrender.com` to share with the class.

Render's free plan goes to sleep after a period of inactivity. Open the address a minute before class so it can wake up.

## Project layout

```
server.js          game server: rooms, physics, hits, bots, wind
public/shared.js   rules + physics shared by the server and the browser (tune the balance here)
public/sound.js    synthesized sound effects
public/game.js     browser client: lobby, drawing, controls, camera
public/index.html  page layout
public/style.css   styles
```
