# Black Tide

An original pirate trick-taking card game for 2–8 players. Each round you bid exactly how many tricks you'll win.
Play online with friends: one person creates a room and shares the link. There's no server and no sign-up.

## How it works
- Static files only (`index.html`, `style.css`, `game.js`, `app.js`), so any free static host works.
- Players connect peer-to-peer through WebRTC ([PeerJS](https://peerjs.com), using its free public broker).
- The host's browser runs the game and saves it after every move. If the host reloads or loses connection, the room reopens with the same code and everyone reconnects automatically. While the host is away, the game is paused.
- Guests who reload rejoin their seat automatically (same browser).

## Play locally
    python3 -m http.server 8000     # then open http://localhost:8000

## Host for free on GitHub Pages
1. Create a new public repo on GitHub, e.g. `black-tide`.
2. Push these files:
       git init && git add . && git commit -m "Black Tide"
       git branch -M main
       git remote add origin https://github.com/<you>/black-tide.git
       git push -u origin main
3. Repo → Settings → Pages → Source: "Deploy from a branch", branch `main`, folder `/ (root)` → Save.
4. After about a minute the game is live at `https://<you>.github.io/black-tide/`.

Netlify Drop (drag the folder onto https://app.netlify.com/drop) or Cloudflare Pages also work.

## Tests
    bun test/rules.test.js   # or: node test/rules.test.js

## Known limits
- Peer-to-peer can fail on some strict corporate or mobile networks (no TURN relay is configured).
- Voice chat connects everyone to everyone directly, so it works best with up to about 6 people talking at once. It needs microphone permission, and the same networks that block the game can block voice.
- The save lives in the host's browser only. If the host switches to another device, or doesn't come back within 12 hours, the game is lost. Guests give up reconnecting after 3 minutes; they can reload to rejoin later.
