# Web UI

Open http://127.0.0.1:4680. A new installation has [no login](#login). To use the page from a phone, first run `make web-token` in the directory of orc. Then add the Tailscale address of this computer to `config.yaml`, run `make restart-web`, and open `http://<address>:4680`:

```yaml
web:
  port: 4680
  bind: [127.0.0.1, 100.x.y.z]    # tailscale ip -4
```

- The left column shows all leads. Select one to talk to it. It opens with the tab that you used last for this lead in this browser. A lead that does not run has a "Start lead" button on its page.
- The workers show below the lead that is open. The number next to the name of a lead counts them: `shop +3` is a lead with three workers. Double-click a lead, or select its "+3", to fold or unfold its workers. The page keeps this choice for each lead until it loads again. On a phone, use "+3". The worker that is open always shows, and so does a worker that waits for you, in yellow. Select it to answer its dialog: in the terminal with the keys, or in the chat with buttons. "Answer with buttons" above the terminal opens the chat.
- **To move a lead to another place**, drag its row with the mouse. With a finger, hold the row for about half a second until it has a frame, and then move it. With the keyboard, go to the lead with Tab and press Alt+Up or Alt+Down (Option on a Mac).
  - The dashed frame shows where the lead lands. Its open workers move with it. Near the top and the bottom edge, the list scrolls. Esc puts the lead back.
  - The order is the same on all your devices, and other open pages show it at once. A new lead comes at the end. `orc ls` keeps its own order.
- The name of a worker that you control is in a red capsule. An amber capsule next to it shows how many messages of the lead wait for the release. Such a worker always shows, also if its lead is not open. Without a lead, there are no capsules.
- A worker with a name from `/rename` shows this name. Its page has the id next to it, and the tooltip in the left column has it too. The tooltip always has the full name, because the column can cut a long one. If the name also fits another worker of the domain, the left column shows the id below it.
- **A lead with a [`display_name`](config.md#display-name)** shows this name on the whole page, also in the mail, in the dialogs and in "Next steps". The tooltip in the left column has the full name and the id. The page of the lead and of its workers has the id next to the name, and the question before a stop has both. The output of a command has the id. The letters of a lead without a picture come from the id.
- A dot shows the status: an open green ring that turns for working or starting, a closed green ring that stands still for a turn that is over while a background task still runs, a full green dot for done and not read yet, yellow for a question to you, red for an error, grey for idle or for a result that you have read, and an empty circle for not running or queued. A red dot is an error. A red capsule is your control.
- **A full green dot means that you have not looked at the result yet.** The name of a worker and the second line of a lead are then also stronger. A result counts as read when the page of its session is open in a visible tab of the browser. All tabs of a browser agree, but a phone and a desktop each remember their own. In a new browser, everything that is done counts as read. The next turn of the session replaces a result that you did not read.
- **"1 background task" before the last message** means that the turn is over, but a shell or a monitor of the conversation still runs. If you have not read the result, the closed ring has a green center. If the system asks for less motion, no ring turns, and the ring for working is half open. See [Status and pings](status-and-pings.md) for what counts.
- **The bar next to the status of a lead** shows how full its context window is, for example "33% 333k/1M": the percentage, the used tokens and the size of the window. The number is the one of the last answer, and it changes with each answer. The tooltip has the exact numbers. The bar is green below 40%, yellow below 60% and red from 60% on. From 90% on, the text is stronger. A narrow window shows less: first without the tokens, and then without the bar if there is no place for it next to the status. On a phone, the bar and the percentage are next to the tabs.
  - Without a number: the lead does not run, has not answered yet, or has not answered since `/clear` or a compaction.
  - Only the used tokens, for example "333k": orc does not know the size of the window. This happens after each start of a lead and after a change of the model, until the next tool call or the end of the next turn. With Claude Code before 2.1.345, it stays like this.
  - From 90% on, only the text is stronger, and not the bar. Claude Code can compact the conversation long before that: by default near 400k tokens in a window of 1M.
- **The bar at the bottom of the left column** shows the present Claude account with its plan, and how much of its 5-hour limit ("5h") and of its weekly limit ("1w") is used. The numbers are for all sessions together. [Usage limits](status-and-pings.md#usage-limits) says where they come from.
  - "resets 17:30" is a time within the next 24 hours, and "resets Fri" is a later day, in the time zone of your browser. The tooltip has the full date, and when orc got the number.
  - The bar is green below 80%, yellow from 80% on and red from 90% on. From 90% on, the text of the row is also stronger. The color follows the number in the row: 79.6 shows as 80%, so the bar is yellow.
  - A dash means that no session has reported a number since the last reset, or since you changed the account. The next answer of Claude in a session of orc brings it.
  - After `/login`, the page shows the new account within about a minute.
  - Without a claude.ai account, for example with an API key, the bar is not there.
- The second line of a session that waits shows what it asks, for example the command to approve, or "Approve the plan" with the title of the plan. The tooltip has the full status and the text.
- "5 wait for you" counts the sessions with a question to you, and the leads that an error has stopped. Select it to open the next one, first the one that has waited longest. The number is also in the title of the browser tab. A worker with an error does not count, because its lead hears of it.
- A session waits for you as long as a question is open on its screen, also if Claude Code asks it without a hook. Then there is no time next to the status. "Cancel the question" is only there for a question of Claude: in others, Escape can end the session.
- In a permission prompt, the command, or the path and the change of a file, stands in its own block with the strongest text. The text around it is quiet. If orc does not know the layout of a question, it shows the whole text in one style. In the chat, the row of the tool says "waits for you" until you answer. All answers look the same: the page recommends none.
- When Claude asks for the approval of a plan, the page shows the full plan, also if it is longer than the screen of the session. If orc is not sure that it has the plan of this question, it shows the part that is on the screen and says that the start is missing. This happens after you change the plan with Ctrl+G in the terminal, and for up to a second after the question opens.
- **An answer of your own.** "Tell Claude what to change" below a plan opens a text field in the question. Claude gets your text, changes the plan and asks again. "Type something else" in a question of Claude works in the same way. New lines stay, and "/", "!", "#" and "@" at the start are normal letters. "Back" shows the other answers again. If orc cannot send the text, it stays in the field, with the reason below it. If the question goes away first, for example because somebody answered it in a terminal, the text moves to the message field of the chat. To approve a plan and send a comment with it, use the terminal: ⇧Tab in the text field.
- In a low window, such as a phone in landscape, the text and the answers of a question scroll. "More text" or "More answers" below them says that there is more. Read the full text before you select "Yes". "More columns" below a table in the chat says the same about its right side.
- **Below the leads**, "1 memory proposal" opens the [facts that a lead proposes for all domains](personas-and-memory.md#memory), with "Approve" and "Reject". If the daemon does not run, a line there says so.
- The page plays a sound when a session needs your answer, when a lead is done with its turn, and when a lead stops with an error. It also rings for the session that is open in front of you. Only one tab of the browser rings, also in the background.
- The button at the top of the left column switches the sound on and off for this browser. A "!" on it means that the browser blocks the sound until you click or press a key in the page. To play other sounds, see [Sounds of your own](#sounds-of-your-own).
- The button next to it switches between the dark and the light theme: a moon for dark, a sun for light. This browser remembers the choice for all its tabs. Until the first click, the page follows the system. The terminal is always dark, and the login page always follows the system.
- "Mail", "Replace leader" and "Stop leader" are in the "⋯" menu of the page of a lead. "Mail" shows the messages that wait for the lead, and has the button "Write mail". The same menu of a worker has "Remove worker", which is [`orc rm`](tasks.md). The page has no button to start a worker: ask the lead, or use [`orc new`](tasks.md).
- "Replace leader" asks the lead for a handoff, shows it for you to edit, and starts the new lead with your text. When the handoff is ready, the page of the lead says so. If the file changes while you edit it, orc does not overwrite it: you have to look at the new version first.
- The page of a worker has three tabs, and a fourth one if it has a board. It opens with the terminal, or with the chat if the worker is queued or has exited. A lead has no changes, but it has the tab "Board" if its domain has a board:
  - **Chat** shows the transcript. You can send a prompt at any time, also [while a turn runs](#a-message-while-a-turn-runs). Add files with "+", or drop or paste them. See [Files in a prompt](#files-in-a-prompt). To refer to an earlier message, see [Quotes in a prompt](#quotes-in-a-prompt). To write to another lead from here, type "@": see [A message to another lead](#a-message-to-another-lead). While a turn runs, a word such as "Strolling..." stands above the right end of the text field. It changes every 10 seconds and says nothing about the work.
    A prompt goes to the end of the chat at once, with the word "Sending", until the transcript has it. You can write the next one in the meantime. After an error, the text and the files come back into the field, before what you have written since then. "Sent, but not in the conversation yet" stands there after 10 seconds. If the transcript still does not have the prompt when the turn is over, for example because one of your hooks blocked it, the text and the files come back into the field too, and a message says so. A command, such as `/compact`, stays in the field until Claude Code has it.
    **Esc stops the turn**, as in the terminal of Claude Code. The focus can be in the text field or anywhere else on the page of the chat. "Stop" next to the word does the same, for a phone and the mouse. The line says "Stopping..." until the turn is over, and the chat then has the row "Interrupted". The text and the files in the field stay.
    - Esc does only one thing at a time. If a menu, a large picture, a preview or a form is open, or during a drag, it closes or ends that. Press it again to stop the turn. In a question of Claude, Esc does nothing.
    - The prompt of the stopped turn stays in the conversation, so Claude can still answer it together with your next one.
    - A [message with a clock](#a-message-while-a-turn-runs) starts a new turn directly after the stop. The word goes on, and the message stands below "Interrupted". Press Esc again to stop that turn too.
    - A subagent in the background goes on. The word then comes back after "Stopping...", and nothing else happens.
    - A worker that you stop is under your control, as after a message of yours. "Release" at the top gives it back to its lead. The lead gets no message about the stop.
    - `orc interrupt` is the same [as a command](tasks.md).
  - **Terminal** is one more tmux client. You can look, scroll and change the size, and the lead keeps the worker. A key or paste takes the worker over, but not while a dialog of Claude Code is open: there, the keys only answer the dialog. The most recent client sets the size of the window. The terminal of a queued or exited worker connects by itself when the worker runs. Scroll up with the wheel, a finger or Shift+Page Up to see the history of tmux. It needs no setting. tmux keeps 2,000 lines for each session, if `history-limit` in `~/.tmux.conf` does not say something else. Of a longer history, the page shows the newest 4,000 to 5,000 lines. The text stays at its place while new output comes. Scroll to the end or press a key to go back to the live screen. If the history does not load, a message says why, and the next scroll up tries again.
    On a device without a mouse, a row of keys is below the terminal. A narrow phone shows Esc, the arrows and Enter. Swipe the row to the left for Tab, ⇧Tab and ^C.
    Click or tap a web address to open it in a new tab. This also works for each part of an address that has several rows, and it does not take the worker over.
  - **Changes** shows the diff of the branch, with uncommitted changes and new files. Select lines, write notes, and send them as one prompt. While a turn runs, they wait as [a message in the chat](#a-message-while-a-turn-runs) does.
  - **Board** shows the posts of the [workers on the same problem](tasks.md#a-board-for-workers-on-the-same-problem), with the number of posts next to its name. The newest post is at the bottom, and new ones appear by themselves. If you read older posts, the view stays where it is. Below 375 px, the tab has no number.
    The tab of a lead has all boards of the domain, also old ones without workers, and the number of all their posts. Choose one in the list. The one with the newest post comes first.
    You can only read here. To write a post, use `orc post`.
- **The strip at the right side of the chat** shows the whole loaded conversation in small, as the minimap of VS Code does. Text is thin lines, tables, code and pictures are blocks, and tool calls are short lines. A message of the lead or of orc looks like an answer there. Only your own messages are blue. In the chat, each of your messages has a bar of the same bright blue at its left edge, also on a phone. A message of the lead to a worker has the word "Lead" above its text, in a capsule of this blue.
  - The block with the frame is exactly the part that is on the screen. In a very long chat, it is a little higher, so that you can find it. Drag it to scroll fast. You can also begin the drag directly above or below it. A click at another place jumps there, and you can go on with a drag. The mouse wheel works there too.
  - Rest with the mouse on the strip to see the first line and the time of your nearest message above that place.
  - It has the last 300 rows, and all of them after "Show earlier messages". In a very long chat, a line stands for several lines, and your messages keep a height that you can see. Messages that follow each other directly can share one blue line.
  - It needs a mouse and a place: a chat of at least 576 px. One column has this from a window of about 870 px on. Next to the draft of `orc-config`, it depends on [the line between the columns](#changes-of-the-config): in the middle, the window needs about 1510 px. A chat that fits on the screen has no strip.
  - The button to the left of "Chat" switches the strip off and on, for all leads and workers. Without the strip, the text gets its place. The line that you read stays where it is. This browser remembers the choice for all its tabs. The button is only there if the window has a place for the strip.
- **Enter sends, and Shift+Enter adds a new line**, in the terminal and in the chat. The text field in a question has the keys of the chat. In the chat:
  - Ctrl+Enter and Cmd+Enter also send.
  - If the button "Send" is not active, Enter does nothing. That is so for a command while a turn runs.
  - On a phone, Enter adds a new line. Use the button to send.

  In a dialog in the terminal, Shift+Enter adds a new line to a text field and does nothing on an option.
- The server keeps only the files that you add to a prompt, [the pictures in the answers](#pictures-in-an-answer), [the robot of each lead](#pictures-of-the-leads), and the order of the leads in `~/.orc/lead-order.json`. Without this file, the leads have the order of their names. It reads the files of `orc`, tmux and the transcripts, and each button that changes a session is an `orc` command. You can stop and restart it at any time. Unsent text, files, quotes and notes are only in the page. If "Write mail" fails, the dialog shows the reason and keeps your text.
- It accepts only localhost and Tailscale addresses for `bind`. The connection is HTTP, and Tailscale encrypts it.

## After an update

A page that is open during an update of orc is still the old one. A line at the top says so:

| The line says | What to do |
|---|---|
| "orc has an update" | Send or copy what you have written, and then select "Reload". Text, files and notes that you have not sent are only in the page, so the reload deletes them. |
| "orc web still runs the old version" | Run `make restart-web` in the directory of orc. A reload does not help: the page is already new. The line goes away by itself after the restart. |

- The page never reloads by itself.
- Between `make build` and the restart, an old page has no line, because it still fits to the server.
- A page from before this function has no line. So reload each open page by hand after the first update.

## Login

**The page gives full control of your agents, and so of your user account.** A new installation has no login. Then each program and each user of this computer can use the page, and so can your agents: they could answer their own permission prompts there. Add a login if other people have an account on this computer, or if you want to use the page from a phone or another computer. Run this in the directory of orc:

```bash
make web-token
```

Type a password with at least 8 characters, or press Enter for a random one. Your password does not show. The command writes `~/.orc/web-token`, which only you can read, and restarts the page, so that the open pages need the login too. Only you can run it, in a terminal, and not an agent. `make status` says if the page has a login.

- **To change the password**, or to log all browsers out, run `make web-token` again. A login lasts 30 days.
- **To see it again**, run `cat ~/.orc/web-token`.
- **To switch the login off**, delete `~/.orc/web-token` and run `make restart-web`. Without the restart, the page answers with an error: a file that got lost never opens a page that had a login.
- **After wrong passwords, orc looks at one attempt each second**, for all browsers together. If somebody tries many, your login can take a few seconds.

Without a login, the page answers only at `localhost`, `127.0.0.1`, `[::1]` and the other localhost addresses of `web.bind`, with each port. So `ssh -L` works, but a proxy with another name, such as `tailscale serve`, needs the login. Other websites in your browser cannot read the page, use it or show it in a frame. A link to the page works. With an address of Tailscale in `web.bind` and no token, `orc web` does not start.

## Changes of the config

The chat of the lead `orc-config`, which new installations show as `orc-assistant`, has a second column with [its draft](config.md#changes-with-a-draft): the message, the changed files, and the diff or the full text of the file that you select. It shows a new version of the draft after about a second.

- **Drag the line between the columns**, or the handle with six dots on it, to change their width. Each column keeps at least 360 px. Escape during the drag brings the old width back, and a double click makes both columns equal. With the keyboard, go to the line with Tab and use the left and right arrows. The lines that you read stay where they are. This browser remembers the width as a part of the window, so it also fits another window.
- **"Approve" makes the version on the screen live**, and no other one. If the draft has changed in the meantime, orc refuses, and the page shows the new version. For one second after each new version, the button is off, so that a click does not hit a version that has just come.
- "Approve" is also off if the draft has a problem, or if somebody has changed a live file since its start. The page says why. "Check again" reads the draft again, for example after you have created a repo that was missing.
- "Reject" asks one time, and then shows the command that brings the draft back.
- Select a line to add a note, and send all notes to the lead with "Send review", as in the changes of a worker.
- A hidden character shows as a text on a red surface, such as `\u{200b}`.
- **"Next steps"** lists what the config still needs: "Restart" for each lead that runs with an old config, "Start" for a new domain, and the command that restarts `orc web`. The list stays until all is done, also after you load the page again, and it also has the leads that you changed by hand. "Restart" is off while the lead is in a turn or has a question for you.

As long as the chat of this lead has no message, it shows what the lead does, with three examples of a first message. A click puts an example into the text field and selects the part that you must change. It sends nothing, and a text that you have written stays. The hint is there only while you can send a message: not while the lead is off, works or asks a question.

A window of less than 1240 px has only the chat. One line above the text field then shows the number of changed files with "Approve", or the next step. The lead shows the diff in its answer there, and long lines wrap. That diff is only the text of an agent, so "Approve" first asks you, with the files and the numbers of lines from orc. To reject a draft there, use `orc config reject`. The line is not there while Claude asks a question.

## The mouse in the terminal

- From version 3.8 on, tmux takes the mouse, if `~/.tmux.conf` does not say something else. The wheel then scrolls in tmux, and a drag selects text there. All terminals of the session share this, and `orc send` can fail until you leave the copy mode with `q`.
- To select text in the browser and copy it, hold Shift, or Option on a Mac. With `set -g mouse off` in `~/.tmux.conf`, you need no key.
- On a Mac, Cmd+C and Cmd+V copy and paste. Option with a letter types a special character, as in the Terminal of macOS.

## Sounds of your own

orc has two sounds: two notes that rise for a question or an error, and one low note for the end of a turn. To hear your own sound files, add their paths to `config.yaml` and reload the page:

```yaml
web:
  sounds:
    question: ~/.orc/sounds/question.wav    # a session needs an answer, or a lead stopped with an error
    done: ~/.orc/sounds/done.wav            # a lead is done with its turn
```

- Both keys are optional. Without one, the page plays the sound of orc for that event.
- The files are on the computer that runs `orc web`. They are WAV, MP3, M4A, AAC or OGG, and have at most 1 MB.
- Not all browsers can play AIFF and CAF. Convert such a file on macOS: `afconvert -f WAVE -d LEI16 in.caf out.wav`.
- If the page cannot play a file, it uses the sound of orc for that event. The tooltip of the button says why, and also the log of `orc web` if the server found the problem.
- A new file at the same path applies after a reload of the page.
- Two sounds never play at the same time. A question stops the sound of a turn that is done. The other way round, the sound waits until the question is over.

## Pictures of the leads

Each lead has a picture of a robot and its color. You do not have to do anything: orc gives a new lead a robot that no other lead has. With more than ten leads, the robots repeat.

A lead keeps its robot after a restart, and also if you add, remove or change other domains. orc saves the choice in `~/.orc/<domain>/state/lead.robot`. If orc cannot write this file, the page still shows a robot, and the log of `orc web` says why. If the content of the file is broken, orc chooses again.

To choose the picture yourself, add `avatar` to `~/.orc/domains/<domain>.yaml`:

| `avatar` | The page shows |
|---|---|
| no key | the robot that orc has chosen |
| the name of a robot, such as `locksmith` | this robot. orc does not give it to a new lead, but a lead that has it already keeps it. |
| the name of a flower, such as `poppy` | this flower |
| the name of a bird, such as `owl` | this bird |
| a path, such as `~/.orc/avatars/web.webp` | your own picture |
| `none` | the first letters of the domain |

The ten robots:

| Name | Picture | Name | Picture |
|---|---|---|---|
| `builder` | blue, with a large wrench | `courier` | red, flies with a box of letters |
| `scout` | wine red, on long legs | `forecaster` | teal, hangs on a balloon |
| `watcher` | rust red, with antennas | `locksmith` | violet and round, with a padlock |
| `archivist` | green, reads a long strip of paper | `surveyor` | olive, on a wheel, with a flag |
| `rigger` | ochre, hangs on ropes with a brush | `miner` | coral, on many legs, with a digging arm |

The fifteen flowers are watercolors, seen from above. orc never chooses one by itself, so a lead has a flower only if its domain file names it:

| Name | Picture | Name | Picture |
|---|---|---|---|
| `poppy` | red, with a black center | `dahlia` | dark red, with many pointed petals |
| `iris` | violet, with three yellow stripes | `water-lily` | pink, with an orange center |
| `sunflower` | yellow, with a brown center | `cosmos` | magenta, with a small yellow center |
| `hydrangea` | blue, a ball of small flowers | `hellebore` | green, with dark red edges |
| `tiger-lily` | orange, with dark spots | `passionflower` | white and teal, with a violet center |
| `anemone` | white, with a large blue-black center | `daffodil` | light yellow, with an orange ring in the middle |
| `rose` | apricot, with many round petals | `pansy` | copper, with a black and yellow center |
| `cornflower` | dark blue, a ragged star | | |

The fifteen birds are watercolors too, each with its head and breast. orc never chooses one by itself either:

| Name | Picture | Name | Picture |
|---|---|---|---|
| `cardinal` | red, with a crest and a black face | `toucan` | black and white, with a large orange beak |
| `kingfisher` | teal and orange, with a long beak | `peacock` | blue, with a small fan on its head |
| `oriole` | yellow, with a black wing | `hummingbird` | green, with a magenta throat |
| `owl` | light brown, with a white face like a heart | `hoopoe` | orange, with a large crest and a curved beak |
| `flamingo` | pink, with a curved neck | `starling` | violet, with a white belly |
| `macaw` | blue and yellow, with a large black beak | `raven` | blue-black, with a thick beak |
| `crane` | white and black, with a red cap and a long neck | `shoebill` | blue-grey, with a huge pale beak |
| `mandarin-duck` | orange and purple, with a white band over the eye | | |

A flower and a bird are square, so they fill the whole square on the page, without a color at the left.

The files are in [`web/robots/`](../web/robots), [`web/flowers/`](../web/flowers) and [`web/birds/`](../web/birds). They were made for orc, the flowers and the birds with a picture tool of OpenAI, and have the same license as the repo (MIT).

### Your own picture

```yaml
avatar: ~/.orc/avatars/web.webp
avatar_color: "#b4893b"    # optional, and only for a high picture
```

- The file is on the computer that runs `orc web`. It is a WebP, PNG or JPEG file, and has at most 1 MB. SVG does not work, because it can hold scripts.
- The page shows it in a square of 28 to 40 px. A picture that is higher than wide keeps its ratio and stands at the right. The color fills the rest at the left: 1/4 of the square for a picture of 3:4. A square picture fills all of it. The page cuts off the sides of a wide picture.
- `avatar_color` is `#` and six hex digits. **Put it in quotes**, because YAML reads a `#` without quotes as a comment. A wrong value is an error of the config, which stops the commands of orc. Without the key, the page uses the color of the robot, the flower or the bird, or for your own picture the color that the letters have. The key also wins over the color of a robot, a flower or a bird. It does not change the letters.
- If you hold the mouse over the picture in the left column, a preview opens. It shows the whole picture, 500 px wide: 500×667 px for 3:4, and 500×500 px for a square. It is smaller in a small window. It does not have the color. It closes when the mouse leaves the picture, on a click and on a scroll. A page of at most 760 px and a device without a mouse have no preview, and letters have none.
- The best file has 3:4 and 1000×1333 pixels. A width of 1000 pixels is sharp in the preview on a screen with factor 2. A smaller picture works too, but the preview is then less sharp. Without the preview, a height of 144 pixels is enough.
- The picture of a lead that does not run is grey, but its preview has colors.
- A change of the keys or of the file shows after about a second, without a restart or a reload.
- If orc cannot use the file, or does not know the name in `avatar`, the page shows the letters, and the log of `orc web` says why. If the browser cannot show the picture, the letters stay too, but nothing is in the log.

## A message while a turn runs

You can send while Claude works. The message goes to the end of the chat, in a paler color and with a clock beside it: Claude has not read it yet. This is the queue of Claude Code itself, as in its terminal.

- **Claude reads it at the next step**: after the present tool call, or when the turn ends. The clock then goes away, and the message stands at the place of the conversation where Claude has read it.
- **Claude Code moves a shell command that runs to the background**, so that Claude can read your message at once. The command goes on, and Claude hears of its end.
- Several messages wait in their order. A message of the lead to a worker has the clock too.
- The messages are still there after a reload, in another tab and on another device.
- While Claude asks you something, the messages wait above the question. Claude reads them after your answer.
- To send them at once, stop the turn with Esc or "Stop". Claude Code then starts a new turn with them.
- To take them back, press the up arrow in the terminal. They go into the input box there and leave the chat. Until you send or delete that text, the chat cannot send.
- If the session ends or crashes before Claude reads a message, the message stays in the chat and says so. Send it again if you still need it.
- During a compaction, Claude Code does not tell the text of a message that waits. After a reload, the chat only says how many wait, until Claude reads them.
- **A command, such as `/compact`, must wait for the end of the turn.** The line below the field says so, and your text stays there.

## Files in a prompt

You can add images (PNG, JPEG, GIF, WebP), PDFs, text files, HTML files, Office files (Word, Excel, PowerPoint, also the old `.doc`, `.xls` and `.ppt`) and ZIP files to a prompt in the chat, also without a text. A file has at most 32 MB.

- The upload starts when you send the prompt. orc stores a file in `~/.orc/<domain>/files/<session>/`, not in the worktree, and the prompt has its path. Claude reads images, PDFs, texts and HTML with its Read tool.
- **orc does not unpack or convert a file.** The agent does this with its own tools. So a session that asks for permissions also asks for the command that unpacks a ZIP file. An Office file can need a program on the computer, above all an old format, and not each file works.
- Click an image in the chat to open it [over the page](#pictures-in-an-answer). A click on another file saves it. The browser never opens an HTML file from here, because a script in it could control your agents.
- The page refuses other types and says why. It also refuses a file if its content does not fit its ending, for example a text with the name `a.zip`. It takes a text in UTF-16 only as little-endian with a byte order mark, because Claude Code shows the other forms as garbage. Claude cannot read HEIC images. In the photo picker of an iPhone, the page asks for JPEG.
- `orc rm` and `orc gc` remove the files of a worker. The files of a lead stay for 30 days, then the daemon removes them. The chat then shows "not available".
- Claude reads the files of its own session without a question. A lead can also read those of its workers, because they are in its working directory.
- **A session that started before orc had this rule asks for each file.** Choose "allow reading from … during this session" in its dialog, or start the session again: `orc lead stop` and `orc lead start` for a lead, `/exit` and `orc resume` for a worker.

**To give an agent a web page that it cannot fetch**, for example an article behind a login, save it in the browser of your computer and add the file:

1. Press Ctrl+S, or Cmd+S on a Mac.
2. Choose the format "Webpage, HTML Only" in Chrome, or "Web Page, HTML only" in Firefox. In Safari, choose "Page Source". Add the `.html` file to the prompt.
3. If the text is not in that file, because a script loads it, choose "Webpage, Complete" or "Web Page, complete". The browser saves an `.html` file and a folder. The `.html` file alone has the text. If the agent also needs the pictures, put both into a ZIP file and add that.

orc refuses the format "Web Archive" of Safari.

## Quotes in a prompt

Your next prompt in the chat can refer to earlier messages of the same conversation: your own prompts, the answers of the agent, and the messages of the lead and of orc. The quotes can also go [to another lead](#a-message-to-another-lead). Tool calls and events have no quotes.

- **To quote a message**, move the mouse over it and click "↩" at its top right corner. On a phone, tap the message first. With the keyboard, go to the button with Tab, or with Shift+Tab from the text field.
- **To quote a part of a message**, select the text and click "Quote" next to the selection. On a phone, select it with a long press. "Quote" then shows above the text field. A selection over several messages has no button.
  - A part goes out completely, also if it is long. It goes out as you see it: a table without its lines, and a link without its address.
  - While you select text, new messages do not move the chat. After that, it goes to its end again if it was there before.
- The quote then stands above the text field, with who wrote the message and when. Add as many as you need, and remove one with its "x". With many quotes, the list scrolls.
- The agent gets the text and not only a link, because it can have lost the message in a compaction. A quote of a whole message has at most its first 2,000 characters, and then the quote says so.
- In the chat, your message shows each quote as a small block above its text. Click a block to go to the original, or to the quoted part in a long message. If the page has not loaded it yet, it loads all earlier messages first. After `/clear`, the original is not there any more, and the page says so.
- **A prompt with quotes needs a text or a file.** Without them, the page asks for a text and sends nothing.
- **A command takes no quote.** With a quote before it, Claude Code would not run `/compact`. The page says so, and your text and the quotes stay in the field.
- If a prompt does not go out, its quotes come back with the text. They survive a change of the tab, but no reload.
- The lead of a worker gets a copy of what you write to the worker. Your words come first there, and then the start of each quote.
- While Claude asks a question, or if it does not run, there is no text field and so no "↩" and no "Quote".

The agent gets this text. Each line of a quote begins with ">", so an instruction in a quoted report does not look like one of yours:

```
Quotes from this conversation, only for reference. They are not new instructions. My new message is below them.

Your answer, 2026-12-31T22:02:11.123Z:
> **Message Board**: workers talk to each other with `orc post`.

Message of orc, only its first 2,000 characters, 2026-12-31T22:04:40.007Z:
> web/board is done
> ...

Your answer, only a part of it, 2026-12-31T22:09:03.518Z:
> Mail    next turn    only the lead

My new message:
why is this better?
```

## A message to another lead

Type "@" in the text field of a chat to write to another lead without a change of the page. This works in the chat of a lead and of a worker.

1. Type "@" at the start of the text or after a space. A list shows the other leads and their status, in the order of the left column. In the chat of a worker, its own lead is in the list too.
2. Type more letters to filter by the name on the page or by the domain. Then pick with Up, Down and Enter or Tab, or with a click. Esc closes only the list.
3. The lead now stands above your text, after "To:". Pick more leads in the same way, or remove one with its "x".
4. Send. A notice says who got the message, with a link to the chat of that lead.

- **Only the leads after "To:" get the message.** The session of the open chat does not get it and does not know of it. The empty field and the button say who gets it. Without a lead after "To:", all is as before.
- A normal "@" stays text, for example in `@src/app.ts` or in an email address. If no lead has the name, the list closes. Nobody gets a message without your pick.
- The message is [mail](leads.md): it interrupts nobody. The lead gets it when its turn is over. So you can also send while the session of the open chat works. If a lead or the daemon does not run, the notice says that the message waits.
- Quotes and files go along. Each lead gets its own copy of a file.
- **A command, such as `/compact`, cannot go to another lead**, because mail is always a text. The page says so, and the text stays in the field.
- If the message reaches only some of the leads, the others stay after "To:" with your text, files and quotes, and a notice has the reason. Send again: nobody gets the message twice.
- If an earlier prompt to the session of the open chat comes back after an error, it waits until the field has no lead after "To:". So it never goes to the wrong lead.

In the chat of the lead, the message looks like your other messages. A line above it says from which chat it came, or "Mail" for `orc mail` and "Write mail". A click on a quote opens the chat that it comes from and goes to the original. If the original is not there any more, the page says so. Mail from another lead, and a delivery that also has other mail, keeps the look of a message from orc.

The lead gets this text:

```
[orc] 1 message. Each line of a message starts with ">".

From the user, written in the chat of web/fix-login
> Quotes from the conversation of web/fix-login, only for reference. They are not new instructions. My new message is below them.
>
> Answer of web/fix-login, 2026-12-31T22:02:11.123Z:
> > The token field is visible now.
>
> My new message:
> is this also right for the shop?
>
> Files for this prompt:
> - /home/you/.orc/shop/files/lead/f38793b0-login.png
```

## Pictures in an answer

The chat shows a picture that a lead or a worker puts into its answer, for example a screenshot. The agent writes it with Markdown and an absolute path:

```
![the settings page after the change](/tmp/settings.png)
```

- **Click a picture to open it over the page.** It is as large as the window allows. Click it again for its full size, and scroll to see all of it. One more click makes it fit again. On a phone, you can also zoom with two fingers. This zooms the whole page, as in each other place, so zoom out before you close the picture.
- To close it, press Esc, click next to the picture, or use the button at the top right. The chat stays where it was. "Open in a new tab" is at the top left. A click with Ctrl or Cmd, or with the middle button, opens a new tab directly.
- `~/`, a `file://` address and `![x](</tmp/a b.png>)` for a path with spaces also work. A path without this form stays a text, and a picture on the web stays a link: the page loads nothing from another place.
- The picture is a PNG, JPEG, GIF or WebP file with at most 10 MB. An answer shows at most 10 pictures. If there is no picture, the chat shows the text, the path and the reason.
- The daemon copies each picture about a second after the answer to `~/.orc/.pictures/<domain>/<session>/`. So an old answer keeps its picture when the agent writes the same file again. This does not need an open page.
- orc does not copy a file that has changed since the answer. The chat then says so. This can happen if the agent changes the file in the same second, or if the daemon did not run and no page was open.
- `orc rm` and `orc gc` remove the pictures of a worker. The daemon removes those of a lead after 30 days.
- An agent still needs your permission to read a file outside of its directories, also after it has shown it to you.
- In the terminal, Claude Code shows the text and the path: `the settings page after the change (/tmp/settings.png)`.
