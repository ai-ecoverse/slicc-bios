# slicc-bios

![A big laced boot of waffle and felt with lit windows, a door and a chimney](https://raw.githubusercontent.com/ai-ecoverse/slicc-bios/main/docs/hero.webp)

The loader for [SLICC](https://github.com/ai-ecoverse/slicc) 7, at <https://seven.sliccy.ai/>. A small BIOS page installs a whole operating system into your browser: a WebAssembly kernel with bash and coreutils, a package manager, SLICC's agent and its UI. Everything lives in the browser's private file system (OPFS) and runs in the tab. No server runs your code.

## Why it exists

A browser tab is a good home for an agent: sandboxed, everywhere, and online. But a full system is too big to load as one page. So slicc-bios loads a tiny BIOS, downloads pinned npm packages into OPFS, checks every file against its lockfile, and serves the real UI from OPFS through a service worker. After that, SLICC starts offline and updates itself in place, package by package.

## Getting started

Open <https://seven.sliccy.ai/> in a desktop Chromium browser (Chrome, Edge, Opera). The first boot shows its steps while it downloads from npm (open OPFS, start the installer, install packages, add the UI, register the service worker, serve the UI). Later boots reuse what is installed. Without a connection, opening SLICC or pressing **Reload** starts the installed version; if it isn’t completely installed or a file is damaged, the page says that SLICC needs a connection. If the UI can’t import its host check or the module lacks the required functions, it goes through the BIOS once to restore its files and tries the real policy again. The repair log distinguishes a rejected import from missing exports, reports the SHA-256 of the `./seven-host.js` response, and compares the old and new seed versions. When the host check loads again it prints the original and restored response digests side by side. A missing measurement reads `unknown`. If the check is still missing, SLICC stops and offers **Reload** instead of starting unchecked. If the UI’s own code (`./follow.js`, `./follower.js` or `./os.js`) fails to load or start, SLICC also goes through the BIOS once to restore its files. The repair log names the module, the error’s type and its message, with quoted text and addresses left out. If it fails again, SLICC shows the error and offers **Reload**. A start gets one such trip: a page that just came back from one shows the error instead of going round again. If a step fails, the page says which one and offers **Try again**. If the browser doesn’t open SLICC after the last step, the page asks for it again twice, and offers **Try again** after about a minute. If the browser’s storage is full, SLICC still starts, and a notice says that it can’t save anything until you delete files. If it isn’t completely installed, it can’t start, and the page says so: your files are still there, so make room on the device and reload. A browser without service workers for the page gets a *SLICC can’t run in this browser* card that says why.

SLICC 7 is also served next to SLICC 6 at <https://www.sliccy.ai/7/>. On that origin it offers, once, to move your SLICC 6 files into SLICC 7.

**Install it as an app** from the browser's install button: that's the surest way to keep the browser from clearing SLICC's files when disk runs low.

## What you get

| Panel | What it does |
|---|---|
| **Terminal** | `bash` sessions on the kernel, starting in `/home` as root. Open as many as you like with **+**. |
| **Files** | The OPFS tree. Open files in tabs, **Edit** and **Save** (`Mod+S`). Mounted folders show here too. If a program has a file open for writing, your save replaces it and the program’s next write fails with *Stale file handle* (`ESTALE`). |
| **Chat** | SLICC's agent, one chat per cone or scoop. |
| **Agents** | Your cones and their scoops, with status. **New cone** in the header picker. |
| **Memory**, **Changes**, **Freezer** | What the agent remembers; what agents changed in git repositories (**Accept** or **Revert**); past conversations (**Thaw**). |
| **Approvals** | Every `sudo` and secret request, waiting or answered. |
| **Network** | How programs reach the internet, linked devices, Tailscale, guests. |
| **Install / Update** | What's installed, what changed, and optional packages. |
| **Settings** | Theme, model, accounts, MCP servers, and the capture and device switches. |

SLICC tabs on the same origin share one kernel and agent. If a tab can’t reach the others within 10 seconds while it starts, it says so and offers **Reload**. If the browser cuts open tabs off from SLICC’s files, as an iPhone can do to free memory, or deletes the files, they reload by themselves and SLICC starts again; if it happens again within a minute, or the files don’t come back within 10 seconds, they offer **Reload** instead.

### The shell

The base system has `bash`, coreutils, findutils, `grep`, `sed`, `gawk`, `diff`, `patch`, `rg`, `jq`, `less`, `tree`, `tar` with `gzip`, `xz` and `bzip2`, `curl`, `mount`, `man`, `pnpm` (with `npm` and `npx`), `playwright-cli` and `curlwright`. Commands for serial ports, USB, HID, Bluetooth and MIDI come with it too. Most tools arrive in the background right after the first boot; until one is there, its command says it's still installing. If SLICC can't get one, for example because npm doesn't answer, the command and the tool's row in Install / Update say so, the row with the reason and **Retry**; SLICC looks for it again five times in the next ten minutes, and then at every update check. If pnpm fails for a whole batch, SLICC installs its missing tools one at a time, so one download that doesn't work keeps only its own tool away. For the first eight tools that happens before the agent's start stops waiting when the download fails quickly; one that hangs is given up after three minutes, and the rest follow after that. The agent's start waits, for at most two minutes, until the first eight tools are installed: `grep`, `sed`, `curl`, `tar`, `gzip`, `jq`, `rg` and ncurses' `clear` and `tput`. The others install after that start has ended, whether the agent started or not, or as soon as SLICC knows there is no agent to start, and they wait for it at most two minutes, so they don't slow the agent's start. Until each one lands, its command answers the agent and you alike that SLICC is still installing it.

```sh
# whoami
root
# cat /sys/class/dmi/id/bios_version             # the SLICC BIOS you run
# curl -s https://registry.npmjs.org/@ai-ecoverse/slicc-bios/latest | jq -r .version
# echo '<h1>hello</h1>' > /home/hello.html    # appears in Files
# man jq                                      # pages from www.sliccy.com
# upskill outdated --dest /usr/share/skills   # check global skills for updates
```

The BIOS names itself the way Linux names firmware. `/sys/class/dmi/id/` holds `bios_vendor` (`ai-ecoverse`), `bios_version` (the BIOS release, such as `3.4.1`), `bios_date` (`MM/DD/YYYY`), `bios_release` (`3.4`), `sys_vendor` and `product_name` (`SLICC`). `/etc/os-release` links to `/opt/slicc/os-release`, which has `NAME=SLICC`, `VERSION_ID` and `BUILD_ID` (the commit). Every user can read them, and no user can change them, root included.

### The agent

Chat needs a model account under **Settings → Accounts**: an AWS Bedrock API key, or **Connect** on the Adobe account, which signs you in and keeps the key in the vault. The agent's requests need a route the browser's CORS rules don't block, so install [slicc-extension](https://github.com/ai-ecoverse/slicc-extension), open seven in Sliccy Browser, or link a computer (below).

Cones are agents you talk to, each its own user. A cone starts scoops with `agent --prompt …` (wait for the answer) or `agent --async …` (report back later), and `agent send` in a `crontab` schedules work. **Settings → MCP servers** adds MCP servers by name and `https:` URL. See [slicc-agent](https://github.com/ai-ecoverse/slicc-agent).

**Dreams:** when a cone has been quiet for 8 hours (time with SLICC closed counts, so it can be seconds after you open it), the agent tidies a folder of notes on its own and files there what it learned, if it fits what the notes are about: the wiki the cone set up, or the folders you list in `dream.bundles` (`[]` turns dreams into notes off). It uses the cone's model, unless you name another in `dream.model`. Each folder's dreams run as a kernel user of their own, `dream-<id>`, with no `sudo`, no secrets, no network and no mounted folders, and they never ask you for anything. For notes in a cone's home or on your computer, a dream works on a copy, which the agent writes back when it's done; it can list, search and read the cone's other files, but can't change them. `memory dreams` in the cone's terminal says what each dream did and how to get an old note back. Dreams need Chromium.

The programs a dream runs, including commands you add in `dream.allow`, find only the notes, the dream's own files and what is installed for every user.

The agent installs in the background into `/opt/agent`, so boot never waits for it; a new version offers **Restart agent**, which keeps your conversation. Developer mode doesn’t offer deprecated agent versions. Install / Update shows npm’s reason. If you already have it, **Back to certified** returns to SLICC’s own version.

### sudo and approvals

Your terminals are root; agents aren't. SLICC refuses to act for an agent process whose connection it can't identify. User names that start with `dream-` or `guest-` are reserved: SLICC gives their programs no `sudo`, no secrets, no network and nothing else. When a cone runs `sudo`, the agent's judge decides or asks you in Approvals (**Deny and stop** also ends its turn); without a running agent, SLICC asks you itself. Scoops can't `sudo`. A person's approval lasts 5 minutes in that terminal, as in sudo(8). `slicc-denials` summarizes what the kernel refused.

**Always** writes a rule to `/etc/sudoers.d/`; a cone with guests asks every time instead.

### Packages

**Install / Update** has a row per part of SLICC (Agent, Kernel, UI, BIOS packages, Tailscale) with version, release notes and pnpm's log. SLICC checks for updates at start, on return to the tab and every 15 minutes, and installs them in place; running programs keep their code, and **Reload** applies the rest. A package whose new version needs a newer kernel than the one that's running keeps its installed version until then, so its commands go on working. If npm can’t deliver the new version at that Reload, SLICC starts with the installed one and installs the new one at a later check. Before SLICC replaces an installed package, or puts back a changed file of its own, it asks every open tab to let go of it. A program that still has such a file open fails at its next read or write with *Stale file handle* (`ESTALE`), and so does a shell script from that package that bash hasn't read to the end. SLICC doesn't wait for a tab that runs a kernel older than 1.207.0 or doesn't answer within 2 seconds. If a program holds a file so that SLICC can't replace it, the update stops and names the file; close that program and try again.

**Optional packages** lists tools SLICC doesn't preinstall, each at npm's latest release that passes SLICC's gate: npm provenance from its publisher's release workflow on `main`, not deprecated, and fit for SLICC's kernel. Otherwise, or while npm can't show where the newest one was built, the row says why and offers the newest older release that passes. SLICC picks its own tools the same way. A package that needs `bash`, `sed` or another part of the base system uses the one SLICC already has, so installing it brings no second copy:

git, the GitHub CLI, OpenSSH, Biome, Node.js, Python and its data tools, uv (Astral's, with `uvx`), Ruby, Perl, zip, xxd, ImageMagick, poppler, qpdf, libheif, SQLite, rsync, screen, the BIND tools, websocat, ntfy, GnuPG, mcpcat, `slicc`, `serve`, and the Linux, Windows and macOS runtimes.

Python's data tools are one set of versions that SLICC tested together. Their row offers **Update** when SLICC ships another set, even if the version number is the same. If you changed the set's lockfile in `/opt/slicc/pydata`, SLICC keeps your version and offers no Update.

A release withdrawn for a security problem, such as git before 2.55.1 (CVE-2026-111760), is never offered. If one is installed, by you or by an agent with `pnpm add -g`, a notice in the chat says so, and so does its row. **Update** in that row replaces every unsafe copy; SLICC never does it without your click. A dismissed notice comes back the next time SLICC starts.

`pnpm add -g` in the terminal still installs anything; SLICC just doesn't vouch for it. pnpm skips releases less than a day old. So that `npm install -g @ai-ecoverse/<package>@latest` in root's terminal gets the newest one anyway, SLICC gives root a `~/.config/pnpm/config.yaml` that exempts `@ai-ecoverse/*`, unless that file exists; deleting the line turns it off. **Your own packages** for every agent (skills, prompt templates, roles, commands) go in `/opt/user`, which only root can change:

```sh
cd /opt/user && pnpm add <package>          # in your terminal
cd /opt/user && sudo pnpm add <package>     # from a cone, with your approval
```

**Webhooks with ntfy:** on `sliccy.ai`, `slicc ntfy setup` gives your kernel user a token on SLICC's ntfy gateway and makes `https://ntfy.sliccy.ai` ntfy's default host, and `slicc ntfy hook add <name>` prints a webhook URL whose deliveries arrive on the topic `<name>` (with `--secret`, the gateway checks GitHub, Stripe, Standard Webhooks, Slack and GitLab signatures). Both come with the `slicc` package ([slicc-cli](https://github.com/ai-ecoverse/slicc-cli)) and work from a terminal or a cone. The token is sealed in the vault: ntfy gets only its placeholder, and the vault fills the token in for `https://ntfy.sliccy.ai` once root has added the policy that `slicc ntfy setup` prints, once per user. Until then, and while the vault is locked, ntfy's requests are refused and `ntfy sub` retries every 10 s. `ntfy sub <topic> '<command>'` runs a command per message. Every `$NTFY_*` value is untrusted: quote it, never `eval` it.

```sh
slicc ntfy setup
url=$(slicc ntfy hook add github --secret "$secret")   # give $url to GitHub
ntfy sub github 'agent send cone --lick=webhook --source github "$NTFY_RAW"'
```

### Linux, Windows and macOS programs

Install a runtime from Optional packages and SLICC runs that system's binaries from its shell, picked by the file's first bytes. Without one, running such a file says what it is and which rows to install. Runtimes are large and partly GPL or LGPL code, so they're downloaded only when you ask. See [slicc-runtime](https://github.com/ai-ecoverse/slicc-runtime).

A root image (Alpine or Debian) runs only on the Linux kernel it was built for, so its row offers the newest image that fits your installed Linux and says when a newer one needs a Linux update first. **Update** on Linux updates your installed images in the same step; until npm has an image that fits the new kernel, SLICC keeps your Linux as it is and its row says so. If an installed image and Linux don't fit each other, **Update** in either row picks a release that does, even an older one.

### Folders

- **Mount a folder…** in Files picks a local folder and mounts it at `/mnt/<name>`. SLICC remembers it where the browser allows; otherwise it asks again after a reload. If a rename in that folder didn’t finish and two copies are left, a notice names both, so you can compare them and delete the one you don’t need.
- **In [Sliccy Browser](https://github.com/ai-ecoverse/sliccy-browser)**, on iPhone, iPad and Mac, WebKit has no folder picker, so **Mount a folder…** opens Sliccy Browser's Files picker (`crestFolders`) instead and mounts the folder as `hostfs` at `/mnt/<name>`, named as above. Files shows it by its name, and it comes back after a reload with no new pick while Sliccy Browser keeps the grant. **Eject**, or `umount`, makes Sliccy Browser forget the folder; the folder itself is untouched. A folder Sliccy Browser no longer knows, or won't let this page use, is unmounted and forgotten. Programs can't mount a Sliccy Browser folder themselves. If Sliccy Browser adds `crestFolders` after seven has started, remembered Sliccy Browser folders come back once it arrives, and **Mount a folder…** uses it from then on.
- `mount -t fsa none /mnt/x` from any shell mounts an empty drive; **Insert folder…** in Files fills it. `umount /mnt/x` ejects it.
- `mount -t hostfs <device>/<name> /mnt/h` mounts a folder a linked computer shares.

Mounted folders are open to agents only: `/mnt` belongs to root and the group `cone`, which every cone and scoop is in. Users you added yourself can't enter it. Mount folders under `/mnt`; elsewhere SLICC can refuse a folder that every user could open. Personal cones can write mounted folders. Folders have no file modes or symlinks.

Files refreshes mounted folders when the kernel reports a change. To catch edits made outside SLICC, it also checks after 10 seconds, doubling the wait up to two minutes while the listing stays unchanged. Returning to the tab triggers a check if the last one finished at least 10 seconds ago.

### Devices

SLICC talks to hardware you plug in or pair: serial ports (`serial`, `esptool`, and `/dev/ttyUSB*` for `screen`, `picocom` or pyserial), USB (`usb`), HID devices (`hid`), Bluetooth LE (`ble`) and MIDI (`midi`). It works in Chromium-based desktop browsers.

```sh
serial request && serial open serial1 --baud 115200 && serial console
```

Choosing a device always goes through the browser's own chooser. When an agent asks, SLICC first shows **Choose…** so you make the click. Agents can read devices; writing to one needs `sudo`. Settings has a switch per kind, and an open device shows a chip with **Close**. Every command's flags are in [slicc-devices](https://github.com/ai-ecoverse/slicc-devices).

### Screen, camera and microphone

`screencapture`, `media` (camera) and `hear` (microphone) pass a switch in Settings, the agent's consent or your prompt, the browser's own picker or prompt, and show a live chip with **Stop**. SLICC never captures its own pages or the vault, and refuses a browser tab it can't identify (share a window or the screen instead). It also refuses a capture from a program it can't identify. The composer's **+** menu records audio, video and screenshots into a message.

### Opening pages and files

Programs can open a web page or a file in a new tab, and save a file to your computer. The `open` command from [slicc-open](https://github.com/ai-ecoverse/slicc-open) does it from the shell:

```sh
pnpm add -g @ai-ecoverse/slicc-open
open https://example.com       # a web page
open site/index.html           # a file, in a new tab
open -d report.pdf             # save a file to your computer
```

If you just typed the command, it happens at once. Otherwise SLICC asks you first, and names the program and the file. In a linked device's terminal, a file opens or is saved on that device. A tab shows web pages, text, pictures, sound, video and PDFs; anything else can only be downloaded. A file can have up to 500 MB.

A shown file is not one of SLICC's pages. Its scripts can't read SLICC's storage, cookies or files, and can't use your camera, microphone or devices. Links in it to the files next to it lead nowhere. Its address works only in this browser, until you close or reload the SLICC tab it came from or newer files need the room; to keep a file, download it.

### Sprinkles that show web pages

A sprinkle can show any web page, also one that refuses framing, when slicc-extension or a linked slicc CLI lifts that page's framing headers for the one frame. SLICC itself never reads or sets cookies:

- With **slicc-extension 7.20.0 and later**, the frame gets your cookies for the framed page's own origin, like a normal tab ([slicc-extension README at v7.20.0](https://github.com/ai-ecoverse/slicc-extension/blob/v7.20.0/README.md)).
- With the **slicc CLI 1.91.2 and later** running the tab, it gets your first-party cookies for same-site requests ([slicc-cli README at v1.91.2](https://github.com/ai-ecoverse/slicc-cli/blob/v1.91.2/README.md)).
- With older versions (slicc-extension up to 7.19.1, the CLI 1.90.x), only `SameSite=None` cookies reach it, so many sites show signed out.

In every case, `document.cookie` in the frame sees only `SameSite=None` cookies.

Programs that drive the browser can list and drive a sprinkle's web page, signed in with those cookies (see [Frames inside SLICC's pages](#browser-automation)).

## Reaching the network

Programs in the kernel reach the internet through the first route that applies:

1. **[slicc-extension](https://github.com/ai-ecoverse/slicc-extension)**, if installed: not bound by CORS, so it reaches every site.
2. **[Sliccy Browser](https://github.com/ai-ecoverse/sliccy-browser)'s `crestNetwork`**, on a page Sliccy Browser lists under Allowed Websites while **Let allowed websites reach any site** is on (Settings › Agents, DevTools Port): Sliccy Browser fetches without CORS and without your cookies, so it reaches every site too.
3. **The page's own `fetch`**, which the browser's CORS rules limit. A blocked request gets a `502` saying to install slicc-extension or link a computer.

On top of that you can add exits. The Network panel's **Internet traffic** picker chooses between **Directly**, a Tailscale exit node and a linked device.

### Linking a computer

Run the [slicc CLI](https://github.com/ai-ecoverse/slicc-cli) on your computer:

```sh
npx sliccy@next                   # opens SLICC linked to this computer
npx sliccy@next --mount ~/proj    # also shares a folder
```

The linked computer becomes SLICC's exit for HTTP, TCP, UDP and WebSockets, past CORS. It can share folders (`mount -t hostfs`) and browsers, and `host.slicc.internal` inside SLICC reaches it. For a browser no CLI controls, `slicc open` or `slicc pair` links after you click **Link** in SLICC.

The vault fills in placeholders on requests that go out through a linked computer too. Its slicc CLI sends them only to `https:` on port 443, hands redirects back without following them and logs no credential, but it does see the values it sends: make a computer the exit only if you trust it with them, or list a secret's exits under `[exits]` in `/etc/slicc/secrets-policy.toml`. A slicc CLI too old for this gets such a request refused; update it, or send that host through this computer.

### Other devices and followers

On `sliccy.ai`, SLICC also leads a **tray** on its tray hub. Linked devices shows a join URL:

- `npx sliccy@next <join-url> follow` links a computer anywhere. It gets nothing until you turn on its switches: **View**, **Control** (the agent), **Terminal** (a root shell here) and **Browser** (drive this browser). With Control, `slicc <join-url> prompt`, `watch`, `abort` and `decide` work from its terminal.
- **Open on another device** gives a link and QR code for a **follower** that shows this SLICC instance's chat and terminals, as far as you allow.
- **Make a new join URL** revokes the old one; **Unlink** forgets a device. The tray's webhook URL delivers `POST`s to the agent.

**ntfy gateway:** the first time a program asks for ntfy (`slicc ntfy setup` or `slicc ntfy hook add`, from slicc-cli), the tray claims a home on `https://ntfy.sliccy.ai` with its own credentials, and moves it to each new join URL. Each kernel user gets its own token there, to subscribe, publish and make hooks. SLICC seals it in the vault as `NTFY_TOKEN_U<uid>`, which the vault fills in only for that uid (anyone else, root included, is refused with `record-uid`), and hands out only its placeholder, the same one every time; `slicc ntfy setup --rotate` replaces the token and keeps the placeholder and that user's hooks. A token an older SLICC handed out is replaced the first time its user runs `slicc ntfy setup`. While the vault is locked, SLICC makes no token: a request that needs one fails with `EAGAIN` until you unlock it. The home's owner secret and the tokens stay in this browser's storage, out of the kernel: none shows in `slicc tray`, a log, an error or any answer to a program. Root and sudo members ask without an approval. If the gateway has lost the home, SLICC claims a new one, with new tokens and no hooks. The tray and kernel programs reach the gateway over HTTPS, not through browser automation.

**Guests:** the Network panel's **Guests** invites a person to one live cone through a seat link. A guest sees that cone's chat from the invitation on, with the output of commands you run there, and can propose messages, and nothing else: no terminal, files, settings, approvals or other cones. A line at the top says the conversation began earlier. The cone still knows that part, so a guest can ask about it; to keep it apart, start a new conversation before you invite someone. **Revoke** ends the seat at once. If a guest's page can't connect, it keeps the link and tries again for a few minutes; after that, **Try again** starts over.

**What a guest's work can do:** each message gets a run of its own, once the cone is idle. The run's programs work as a kernel user of the guest's own, `guest-<id>`, in a folder of its own in `/var/guests` that your cones can't open. They find only that folder, SLICC's programs, skills and prompts, what you installed for every user (Optional packages, `pnpm add -g`, skills in `/usr/share`), and a few files in `/etc` that programs need, such as the list of users. Everything else isn't there for them, whenever it was made: `/home`, `/tmp`, mounted folders and the rest give `No such file or directory`, so their temporary files go to `~/tmp`. They have no `sudo` and no internet (so they can't install from npm or PyPI), and in Chromium no network at all, so they can't run a local server either. A guest's files can take up 2 GB, or a quarter of the browser's free space if that's less, but always at least 100 MB, and at most 32 of their programs run at once. The agent reads your cone's files for a guest only one at a time, and only if you say yes: it asks you each time and names the file, and without your yes the guest learns nothing about it. **Revoke** also ends the guest's programs, those in the background included.

**Working without asking:** while SLICC can't confirm that guests are kept out of your other folders, you approve every step of a guest's work, and the switch **Work in their own folder without asking me** can't be turned on. Once it can, a guest can work in their own folder without asking you at each step. The switch is then on in a new invitation, and next to the guest in the Network panel you can change it at any time. A guest you invited before that keeps asking until you turn it on. Unless you chose otherwise when inviting, you still approve each guest message before it starts anything.

- **Runs without asking:** commands and scripts, writing and editing files, and reading the guest's own files. The chat marks these steps **Ran without asking**, for you only.
- **Still asks:** reading one of your files, every time, and whatever isn't work in that folder, such as a screenshot or an MCP server. In browsers other than Chromium, each command asks too. Nothing reaches your folders until you accept it.
- **What ends it:** if you write while a guest's request is running, the rest of that request asks at each step. Turning the switch off counts from the next step, and **Revoke** ends the guest's programs at once. If you mount a folder among the guest's files or the programs and skills they use, and the mount's host may follow links or SLICC's kernel checks owner and mode by name there, each step asks until you unmount it. While another SLICC page in this browser sets itself up, each step asks until it's done. If SLICC stops unexpectedly while a guest's program is running, the work is on hold until you choose **Go on without asking**. The guest's row says why.

**Taking over a guest's files:** the **Guest files** panel lists what guests made in their folders. Choose a folder, open a file to compare it with yours, then accept or discard it; **Accept all** takes only ordinary files, so instructions for the agent and files that can run are accepted one by one. The panel is only in the browser SLICC runs in, not on a linked device, and lists a guest's files for 7 days after their access ends.

**Sharing a folder with a guest:** **Share a folder**, next to the guest in the Network panel, gives them a copy of one of the cone's folders, or of a folder that a linked computer shares. Before anything is copied, you see what stays out: files git ignores, its history, installed packages, other repositories, hidden files, links that lead out, files over 10 MB, and files that look like secrets, some of which you can add one by one. No check finds every secret, so look through the folder yourself first.

- **Nothing reaches your folder until you accept it** in **Guest files**. If you and the guest changed the same file, both versions stay.
- **Update the copy** brings your newer files to the guest; **Take back** ends the sharing. After that, or when the guest's access ends, what they changed stays for 7 days, and a notice comes a day before it's deleted.
- **Linked folders:** once you accept a file there, other accounts on that computer may no longer be able to read it. If SLICC can't recognise the folder any more, take the copy back and share the folder again.

A cone with guests always asks before `sudo`: you can answer once or deny, and no approval covers the next command. Standing sudo rules of that cone and its scoops, from **Always** or written by hand, are set aside while it has guests. A notice says how many; there you can see them and put one back, unless a guest's tool calls aren't all reviewed. Rules for a group, for every user or in `/etc/sudoers` may serve others, so SLICC lists them, and guests wait until you set aside or keep each one; keeping needs reviewed tool calls too. Once no guest is left, and nothing a guest started still runs or is scheduled, **Always** is back, but the rules set aside stay aside: a notice lists them, and you can put back one or all. If SLICC can't tell yet whether a cone has guests, it acts as if it had; if it then had none, its rules come back by themselves.

With the optional `slicc` package, a cone can prompt the agent on another SLICC instance (`slicc <join-url> prompt`) and manage the local tray (`slicc tray`) and its ntfy gateway (`slicc ntfy`), but never decide approvals. A prompt, watch or abort that isn't answered within 50 s fails with `ETIMEDOUT`, naming what it waited for: the vault's scrub, a stream to the other SLICC, or that SLICC's answer. If the command gives up before its prompt has gone out, the prompt is dropped, so a retry doesn't send it twice.

### Tailscale

**Use Tailscale** in the Network panel joins a tailnet (an auth key is never stored). Tailnet names and addresses work from every program, an exit node carries all traffic, and nothing on the tailnet can connect in. A request with a placeholder isn't sent through the tailnet: reach that host directly instead.

If you run your own Headscale server, it needs Headscale 0.29.8 or newer: with an older one, this browser joins but can't reach devices on a Tailscale older than 1.106, exit nodes included. Nothing changes with Tailscale's own service.

### Servers inside SLICC

A server you start in the kernel (vite, `python -m http.server`) is reachable from SLICC's pages as **`http://<port>.kernel.localhost/`**. Inside the kernel, `localhost` is the kernel. WebSockets and cookies don't pass this way, so Vite's live reload needs a manual reload.

### Public previews

The catalog's `serve` command publishes a folder or a kernel server at a public URL on `*.sliccy.now` while it runs:

```sh
serve ~/site                 # live while the command runs; also --port 5173
serve --ttl 7d ~/site        # a snapshot that stays up without SLICC; --list, --stop
```

Anyone with the link can open a preview, so SLICC asks first unless you typed the command yourself. **Public previews** in Settings turns publishing off and revokes everything live. `serve --bridge` also lets the agent drive visitors' tabs; treat those as strangers' pages. See [slicc-serve](https://github.com/ai-ecoverse/slicc-serve).

## Browser automation

`playwright-cli`, `curlwright` or anything reading `SLICC_CDP_URL` drives a browser from the kernel over the DevTools protocol, at `127.0.0.1:9222` inside the kernel. SLICC picks the host:

- slicc-extension (7.10.0 or later) drives the browser SLICC runs in;
- a browser that offers its own DevTools port to the page (Sliccy Browser);
- a browser shared by a linked computer, named `<device>/<browser>`.

```sh
playwright-cli open https://example.com && playwright-cli snapshot
```

Every connection goes through SLICC's guard, which keeps SLICC's pages, the vault and `sliccy.ai` out of reach (no driving, reading, closing, cookies or storage) and holds sign-in popups for life so no program reads a token. The **Browser** panel shows the tabs programs drive and what they did. See [slicc-cdp](https://github.com/ai-ecoverse/slicc-cdp) for the commands and [slicc-browsers](https://github.com/ai-ecoverse/slicc-browsers) for what counts as protected.

A driven background tab can take a Puppeteer click without being brought to the front. Attaching a client does not make the tab report that it is visible. `playwright-cli screenshot` first tries to capture it in place. If a hidden tab hasn't drawn the image in 10 seconds, SLICC refuses the screenshot and discards any late image. Run `playwright-cli tab-select <index> --foreground` and retry when you want to switch tabs.

Seven uses the same slicc-browsers engine as the CLI and extension to classify URLs, targets, frames, isolated worlds, cookie domains and storage keys. Seven decides what to expose on its connections: when it can’t tell a tab apart from SLICC’s pages, it leaves the tab out.
- **Hidden tabs:** a tab that is on a protected page doesn't show up in target lists and can't be attached. A file that a program opened in a tab is on SLICC's own address, so that tab stays hidden too. A step back in history onto a protected page is refused.
- **During sign-in:** the popup stays hidden even after it changes sites. When slicc-extension or the browser’s DevTools port identifies the popup by its marker, an unrelated cross-origin tab SLICC opens with `noopener` stays drivable there. A linked browser or an extension that can’t identify the popup by its marker can also hold those other tabs for life.
- **Pages with a protected frame:** an ordinary page that embeds seven, the vault, the ntfy gateway or SLICC's sign-in relay stays listed and drivable; only that frame is withheld. Programs never get its document, scripts, isolated worlds, requests, cookies, storage or target, and a click or key that would land in it is refused. So is a key while focus sits inside a closed shadow root, where the guard can't tell which frame has it. Its address, and any message that names it, shows only its origin; a program that attached the tab still reads the page's own address whole, even when it names seven or the vault. If the page is on the same site as the frame (`echo.sliccy.ai` embedding the vault, say), the frame shares the page's process, and the page answers only the commands the slicc-browsers engine can check there. That leaves out stock Playwright setup (emulation, named isolated worlds, auto-attach), so `playwright-cli` can't drive such a page; raw CDP within that set works. A page on another site that embeds seven or the vault keeps working with Playwright. A frame that is on one of seven's own sign-ins still keeps the whole tab out.
- **Captures of those pages:** screenshots and screencast frames come back with each protected frame painted over, except an HTTPS seven frame, which stays visible. The ntfy gateway (`ntfy.sliccy.ai`) is not a seven UI host: its frame is painted over even on HTTPS. A PDF that would need painting over (one with the vault or ntfy gateway in it) is refused, and so are a page archive and any capture the guard can't measure. If the browser’s own DevTools port doesn’t return a screenshot of a page with a protected frame within 10 seconds, SLICC refuses it and discards any late image.
- **Blocked loads:** in a tab a program drives, a protected page doesn't load. A protected frame doesn't load either when the program opened the page, navigated it, or ran script or input in it since it last loaded; the browser shows its error page in its place. In a page that was already open, a protected frame loads and is withheld as above. A frame's error page leaves its ordinary page drivable. When the guard fails a protected load of the tab’s main document, it cuts the tab’s sessions before the browser reports the error page, so subscriptions cannot deliver events during that transition. A redirect the guard answers without replacing the ordinary document leaves the tab drivable.
- **Frames inside SLICC's pages:** an ordinary frame from another site that seven's or the vault's own page embeds, such as a sprinkle showing a web page, runs in its own process. It is listed and drivable like any other frame, and so is an ordinary frame inside it. A program can read and script that page, with your cookies for its site. Seven's or the vault's page itself stays hidden, and so do its document, its target, its cookies and storage, captures of its tab and any protected frame inside the ordinary one. On the frame's session, input, captures and commands that act on the whole tab (reload, close, bring to front, history) are refused; script the frame with `Runtime.evaluate` instead. Once a program has attached the frame, a protected page doesn't load in it. A blank or `srcdoc` frame is listed only once the guard has checked that its document doesn't have seven's or the vault's origin. A frame that runs in seven's own process, such as one on another `sliccy.ai` site, has no target of its own, can't be driven without seven's page and stays out of reach. Frames inside a browser page, an extension page or a held sign-in popup stay hidden, and a popup that a frame inside seven's page opens is held.
- **Tabs that turn protected:** if a driven tab turns protected anyway, its sessions are detached and stay closed. The guard does not wait for the navigation notice if the browser has already reported a protected document’s execution context.
- **Puppeteer startup code:** on an ordinary HTTP or HTTPS page, `page.evaluateOnNewDocument` registers code for the next independently verified ordinary document. It can run later than the page’s own first script. Registration is refused if seven cannot verify the current document, including a page on a site shared with the vault whose response headers it did not observe. After registration, a redirect to a protected page is blocked as a failed document load. If that cuts the tab off, seven continues blocking protected loads there for the lifetime of the connection; the program’s sessions stay closed. `page.exposeFunction` also works across ordinary navigations on DevTools, extension and linked browsers. On link, the tab’s own document must be verified at registration. A child frame already present at attachment does not receive the binding until seven observes a new, eligible document commit in that frame. Seven waits for the requesting session to see each verified realm and for the CLI to acknowledge a binding in that context alone. A verified ordinary top-level document gets the binding even if it already contains a protected custom host nested under a same-site frame. The protected frame does not. If the CLI withheld a tab’s document tree, use a fresh ordinary tab: seven refuses executable startup and main-world binding registrations for the unverified tab on that connection. On all three routes, raw CDP can bind a published ordinary default world by `executionContextId`. Only that world gets the function; a sibling frame, an isolated world and the next document do not. Omitting `executionContextName` or setting it to `""` instead requests a binding across eligible ordinary default worlds. A numbered isolated-world binding requires a world the client created. On link, a binding for the client’s named startup world waits for that world to be published in a verified ordinary document. Seven then places the world on the requesting session and binds only the matching context ID. Seven never forwards a target-wide binding or installs executable code in the browser for every future document. If the frame, execution context or document cannot be verified, the guard withholds the installation; a protected document or sign-in popup never gets it.
- **Popups and frames that start blank:** they're shown to a program only after their first page loads, and only if that page is ordinary.
- **No way back from a protected tab:** a tab that is currently on a protected page, including a browser error page for a blocked protected URL, stays out of reach. A `goto` there is refused: “this page or frame is protected and cannot be read or controlled.” Open a new tab instead.
- **Extension frames:** while a browser extension's frame (a password manager's autofill list, say) is in a tab, screenshots, screencasts and input there are refused.
- **Refused outright:** commands in unrecognized DevTools domains, debugger and profiler commands, persistent settings and scripts that can’t be confined to a verified ordinary document, and anything browser-wide that could reach a protected page. A cookie read with a malformed URL is refused rather than sent to the browser. This includes one-label zone hosts that fail IDNA. In a mixed page, an ASCII spelling of such a host keeps seven’s pixels over HTTPS; a Unicode spelling that fails IDNA shows only the zone origin and its frame is blanked, even over HTTPS.

**Read-only leases:** `lease start --allow <https origin> --for <duration>` asks another machine's owner to let an agent read pages where they're signed in; the owner approves with `slicc lease review` and can revoke. Only `goto` and `snapshot` work, and what the agent reads becomes part of the conversation.

## Secrets

SLICC keeps secrets in [the vault](https://github.com/ai-ecoverse/slicc-vault), on its own origin. You type values only in the vault's frame, so neither SLICC's page nor the agent sees them. Programs get placeholders (`fnox_proxy_…`), which the vault fills in only for destinations its rules allow, and output is scrubbed of stored values before the agent sees it.

`sealed ask <name>` (or fnox) asks you for a value. Model and MCP sign-ins are sealed into the vault too, and **Settings → Secrets** lists everything with what used it.

## What you can rely on

- **SLICC's own pages and the vault are out of reach** of every program that drives a browser, the agent and linked computers included. Any file a program writes or opens in a tab is kept apart from them, with no access to SLICC's storage or keys.
- **Secrets stay in the vault.** Values never reach the page, the agent, a log or a URL; programs see placeholders.
- **Agents are separate users.** Installed code is read-only even for root, agents can't change each other's homes, and every `sudo` needs an approval. A scoop has no `sudo` at all.
- **SLICC's code is checked whenever it's served** against the hashes recorded at install. A changed file isn't run; SLICC restores it from npm and tells you.
- **Packages are pinned and verified:** lockfiles with integrity hashes, npm provenance from each repository's `main`, and no install scripts.
- **Capture and devices need you.** Every camera, microphone, screen or device use passes a switch in Settings and the browser's own prompt, and shows a live chip with **Stop** or **Close**.
- **Linked devices get nothing by default.** View, Control, Terminal and Browser are off until you turn them on, per device, and **Unlink** revokes a device for good.
- **Your data stays in your browser**, on SLICC's origin. What leaves is what you send: chats to your model provider, previews to the serve hub, and whatever programs you run fetch.
- **Compatibility:** SLICC needs an `https:` address and service workers. Desktop Chromium gets everything. Other browsers with service workers boot, but slicc-extension, devices and some capture need Chromium. An app's web view on iOS without Apple's browser entitlement can't run SLICC.

## Develop

```sh
npm install
npm start          # serves src/ on http://127.0.0.1:8080/
npm test           # every integration test, three files at a time, then the capture ones alone, in Chrome for Testing
npm run test:node  # only the integration tests that launch no browser
npm run lint
```

There is no build step: `src/` is what's deployed (the BIOS, `sw.js` and `sw/`, and the UI in `seed/`, served as `/os/`). The one exception is `seed/os-release`, which publishing makes from the release's version. Pins live in `src/packages/` (the agent in `agent/`, the catalog in `optional/`); after editing `package.json`, refresh both lockfiles with `npm install --package-lock-only` and `npx pnpm@12 install --lockfile-only`. `src/installer.js` runs before any package is installed, so it imports two modules from jsDelivr at a pinned version: `modern-tar`, and the kernel's `requestRelease`, which asks open SLICC tabs to let go of a file before it's replaced. The kernel version there equals the base set's pin. These two are outside the lockfile, so their hashes aren't checked. The installer has a worker of the page write its files (`src/seed/lend.js`), because WebKit never deletes the temporary copy of a file that was written with `createWritable()`. An open tab keeps the installer it started, so give `INSTALLER_NAME` in `src/seed/writers.js` a new number when pages need something an older installer lacks: they then start their own, and the older one finishes its work.

**The integration tests are the spec.** They live in `test/integration/` and drive SLICC through the page, the terminal, the kernel API and the CLI; a behaviour change comes with a test. `npm run test:node -- <text>` filters the browser-free files by path.

Repository rules:

- **No comments** anywhere (`slicc-lint-comments`), YAML included except `# renovate:` annotations.
- **Unit tests stay out of git:** write them in the gitignored `test/unit/` and run `npm run test:unit`.
- **Changed code must be covered:** the pre-commit hook runs the browser-free integration tests you changed with coverage and requires every staged line of `src/` or `edge/` to run; [uv](https://docs.astral.sh/uv/) provides `diff-cover`.
- **No Markdown** other than README.md and AGENTS.md.
- **A test file has at most 500 lines** (`slicc-lint-suites`, `slicc.suiteLines` in `package.json`), because CI's shards run whole files. Split a long one along its themes, with shared fixtures in a `<name>-fixture.mjs`. The files listed under `exceptions` aren't split yet: each may shrink but not grow, and its entry goes once it fits.
- **The guard stays small:** `src/seed/guard.js` is capped at 1,000 lines (Biome's `noExcessiveLinesPerFile`).
- **Conventional commits:** `fix`, `feat` and `perf` release; the rest don't.

### CI and releases

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) calls [slicc-shared-web](https://github.com/ai-ecoverse/slicc-shared-web)'s pipeline: lint, the whole integration suite (`ci / integration`) on 30 shards for a pull request and 40 in the merge queue, each shard running three test files at a time and then its `capture*` files one at a time, and on pull requests Claude and Codex reviews (`ci / review`), both required. Renovate keeps pins current.

- **The merge queue's fast lane:** a queue entry whose diff only bumps a devDependency, or the slicc-extension sign-in pin in `.github/slicc-extension-sign-in.json`, runs lint, the browser-free tests and the files that reach the bumped package, as listed in [`test/integration/fast-lane/map.json`](test/integration/fast-lane/map.json), on the shards the map gives it, three files at a time and its `capture*` files one at a time, like the full suite (`npm run test:lane -- '<glob>'`). Every other entry runs the full suite, as does any bump of something seven ships (`src/packages/*`), a pin `pins.test.mjs` gates, or a package the test harness reaches. The `lane` check runs main's copy of the lane and the map (the tested commit's first parent), so a change can't pick its own lane, and a base without a working lane means the full suite. It says which lane a run took and why; `HEAD=<sha> node test/integration/fast-lane/lane.mjs` gives the same answer locally.
- **Pull requests:** one whose diff can take the fast lane runs the full suite, and the merge queue gives an entry the fast lane only if its pull request's latest completed CI run on the same head passed all 30 full-suite shards, so every fast-laned bump has passed the full suite on its own pull request, even when `map.json` widened after that run. Other Renovate pull requests run `npm run test:renovate`, the files that caught a bump before, `guest-work*`, whose cases that need work without asking skip while SLICC doesn't offer it, and `security-rights-hooks`, which stops a bump whose new page requests have no line in `src/seed/rights.js` (the single pin for the browser guard engine and its shared vectors runs everything); every other pull request runs the full suite.
- Every night, [`real-clock.yml`](.github/workflows/real-clock.yml) runs the cases in `test/integration/real-clock/cases.json` with the shipped limits in `src/seed/limits.js` and no clock tricks: a click nobody answers (5 min), an agent that never answers (6 min), a pnpm run that goes quiet (180 s), a response body quiet for up to 120 s, and an installer stuck for 120 s. Pull request tests may serve a shorter `/seed/limits.js` from the test server; a page or a production build can't. A failed scheduled run opens or comments on the issue *real-clock limits failed*, and the next scheduled run where every case passes closes it.
- The uv tests read npm as recorded in `test/integration/fixtures/uv-drift.json`, so a homescoop release never turns a pull request red. [`uv-drift.yml`](.github/workflows/uv-drift.yml) compares the live wasi-uv with the catalog's Python: on a pull request that changes the catalog, the shipped kernel or the version picker, and every six hours on `main`, where it opens, updates or closes the issue *uv drift: wasi-uv and the catalog’s Python*. After each wasix-python release, a mismatch is expected until homescoop re-pins wasi-uv. `node test/integration/uv-drift.mjs --record && npm run format` records npm again.
- The polyglot test installs the Linux, Windows and macOS runtimes from npm as recorded in `test/integration/fixtures/polyglot/npm.json`: each runtime's and dependency's manifest and provenance attestation, which seven reads from that record instead of the live registry. It downloads the recorded tarballs by URL before it starts, checks each against its recorded integrity and keeps them in `node_modules/.cache/polyglot/`. `node test/integration/polyglot-npm.mjs --record && npm run format` records npm's latest runtimes again.
- A test against a pinned release that seven doesn't ship (an older agent, extension, kernel, data-tools project or CLI) runs for one month after it was introduced. [`test/integration/compat.json`](test/integration/compat.json) lists each one with its pin, its introduced date and its expiry, at most a month later. `compat.test.mjs` fails a pull request whose tests use a pin the manifest doesn't list: an older-release fixture, a `pins.json`, a released extension ZIP or an npm tarball. The manifest also lists baselines: the released extension and CLI that the extension tests run on, which are re-pinned to the current release within their month instead of deleted. `node test/integration/compat-due.mjs --date YYYY-MM-DD` prints, as JSON, the entries that have expired by that date and the baselines whose month ends within a week. A daily bb automation, not a GitHub workflow, runs that check against `main`. When something is due, it starts an agent that opens one pull request removing the expired tests and one re-pinning the due baselines. Both go through normal CI and review.
- A `bb/**` branch's pull request gets a preview at `https://<branch>.sliccy.ai/`, its own origin, kept 30 days after the last push.
- A release on `main` publishes [`@ai-ecoverse/slicc-bios`](https://www.npmjs.com/package/@ai-ecoverse/slicc-bios) (only the manifests other repositories test against) and deploys SLICC to <https://seven.sliccy.ai/>, so going live needs a `fix:` or `feat:` commit.
- `edge/publish.mjs` uploads `src/` for the [sliccy-ai](https://github.com/ai-ecoverse/sliccy-ai) worker; previews need no secret, and only the release job holds the production token. It adds `seed/os-release`, which it makes from the release's version (`RELEASE_VERSION`, or else the newest `v*` tag on the commit; in a preview, `package.json`'s), the commit and the day. That file is where the BIOS gets its DMI fields and `/etc/os-release`. The test server serves one made the same way. A release retries an upload that meets 429, 5xx or a network error, and sends the files that point to others (`bios.js`, `sw.js`, `packages/`, then `seed/os-release`) after the rest. If it still fails, the job log names every file that wasn't sent: re-run the failed `ci / release` job to upload the same release again. Do that only for the newest release, because an older run would put its own version back on seven.

## Related repositories

| Repository | What it is |
|---|---|
| [slicc-kernel](https://github.com/ai-ecoverse/slicc-kernel) | The WebAssembly kernel: processes, users, files, networking |
| [slicc-agent](https://github.com/ai-ecoverse/slicc-agent) | The agent: cones, scoops, approvals, guests |
| [slicc-spectrum](https://github.com/ai-ecoverse/slicc-spectrum) | The UI and its panels |
| [slicc-vault](https://github.com/ai-ecoverse/slicc-vault) | The vault for secrets |
| [slicc-cli](https://github.com/ai-ecoverse/slicc-cli) | The `slicc` CLI: linking, following, leases |
| [slicc-extension](https://github.com/ai-ecoverse/slicc-extension) | The Chrome extension |
| [slicc-cdp](https://github.com/ai-ecoverse/slicc-cdp) | `playwright-cli` and `curlwright` |
| [slicc-browsers](https://github.com/ai-ecoverse/slicc-browsers) | The engine that classifies browser access, its catalog and the guard’s shared vectors |
| [slicc-devices](https://github.com/ai-ecoverse/slicc-devices) | Serial, USB, HID, Bluetooth and MIDI commands |
| [slicc-runtime](https://github.com/ai-ecoverse/slicc-runtime) | Linux, Windows and macOS runtimes |
| [slicc-serve](https://github.com/ai-ecoverse/slicc-serve) | Public previews |
| [homescoop](https://github.com/ai-ecoverse/homescoop) | The WASI and WASIX builds: bash, git, Python and the rest |
| [sliccy-ai](https://github.com/ai-ecoverse/sliccy-ai) | Hosting, the tray hub and the serve hub |
| [slicc-shared-web](https://github.com/ai-ecoverse/slicc-shared-web) | The shared CI pipeline and test harness |
