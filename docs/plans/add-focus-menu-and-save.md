# The list on focus, and saving like the big managers

The owner asked, on 2026-12-19, for autofill that works the moment a sign-in field is focused, and for
new and changed logins to be offered for saving as reliably as Bitwarden does. Bitwarden's browser
extension (GPL-3.0, as Kemlock is) was read for its behaviour, at bitwarden/clients f16227f
(apps/browser/src/autofill; nothing under bitwarden_license). What follows is Kemlock's own design, in
Kemlock's code: it takes the rules, not the code.

Nothing here loosens what fills. A fill still needs a pick in the menu (or the popup, a shortcut, or
fill on page load), and the menu still takes a click only in plain view (src/menu/gate.ts).

## A. The list opens on focus

1. A new setting, "Show the list when a sign-in field is selected" (`listOnFocus`), on by default, beside
   "Button in sign-in and MFA code fields" (`buttonsOnPages`), which is now on by default too. Both are
   kept with the vault's settings (core/lib/src/vault_service.dart) and mirrored to storage.local for
   the content script (src/background/prefs.ts).
   A vault whose stored settings had the buttons turned off and no word on the list reads the list as
   off too: someone who chose no Kemlock on pages does not get lists after the update. The two are separate
   settings from then on: turning the buttons back on later does not bring the list on focus back by itself.
2. When the person focuses a recognised field (a trusted `focusin`), and the field is empty, editable
   (not readonly or disabled) and not dismissed, the menu opens without taking the focus
   (`openMenu(id, 'auto')`). The focus has to be the person's: a page's own `focus()` makes an event as
   trusted as theirs, so the menu opens only within a second of a trusted press or key seen in the
   document (the browser's `userActivation` is not asked: it lasts seconds and a press in Kemlock's own
   frame gives it), and at most three times in a document between two presses. There are two exceptions, each
   still counted against those three: a field already focused when the document first loaded opens it, once per
   document and within the first three seconds, with no press needed; and a field the page draws and focuses
   after a press of the person's (a form that waits for a fetch, a field in a shadow root, the password step
   after "Next": the focus comes before the scan that knows the field, so it is kept and the scan decides)
   opens it once for each press, when the page focused it within three seconds of that press and the scan came
   within three seconds of the focus.
   Nothing opens while the window has lost the focus, or on a field the browser autofilled.
3. A menu opened this way never takes the focus: the menu page doesn't focus its first item, its unlock
   field or anything else until the person moves into it (a click in it, or the down arrow in the field,
   which hands the focus to the menu that is there). Only a trusted press or key in the menu, or that
   down arrow, ends the waiting; the window taking the focus does not. Tab doesn't reach it: its frame is
   the last element of the page and has `tabindex="-1"` until the person is in. Down arrow in a field
   with no menu opens one with the focus, as today, whenever either setting is on.
   While it waits the menu tells the page nothing: its frame has one fixed height whatever it holds (locked,
   one login or many), and the card in it is that same height with a scroll of its own, so no part of the frame
   is see-through to a click meant for the page; it takes its content's height only when the person moves in
   (a press, a key or a real move of the pointer over it). A click on it counts only after the pointer has
   moved over the menu and it has been in plain view for a second (a key, which needs the focus in the menu,
   after half a second as for any menu). The pointer's travel is measured on the screen (`screenX`/`screenY`),
   not in the frame, which a page can move under a pointer that stays still. The resize that coming in causes
   does not start the second again. A finger or a pen sends no move before a tap: a tap counts as the move
   when the menu has been in plain view for the second already.
   While the vault is locked such a menu has no password field: it says Kemlock is locked and has an "Unlock
   Kemlock" button, which opens Kemlock's own window (the toolbar popup, or its page in a tab: that tab
   brings the page back to the front and closes itself once the vault is open). People
   should never get used to typing the master password into a box inside a web page. The menu opened by
   the button or the down arrow keeps the inline form. When the vault is unlocked every page is told, and
   a field whose list was closed for the lock (or by that button) shows it again on its next selection.
4. Typing in the field closes the menu; emptying the field opens it again.
5. The menu closes when the field loses the focus to anything but the menu, when the window loses the
   focus, when the tab is hidden, and when a single-page site changes its address.
6. A click on a field that has the focus and no menu opens it (the way back after Escape).
7. Escape closes the menu and the field stays dismissed: focus alone doesn't open it again until the
   page reloads; a click or the down arrow does.
8. For half a second after a fill, focus and input events from the fill open nothing.
9. Setup asks for access to all sites on its last step (the spec's "Site access" requirement): without
   it, pages get no script and nothing above can work. Refusing still finishes setup.
10. A press on a field's button is refused when the page has a layer over it that lets presses through and draws something
    where the button's centre is (a background, an image, a shadow, text; a border or an outline alone is not paint): a decoy.
    A layer that draws nothing there (a modal's click-through wrapper, a material design field's one pixel frame) is no cover.

## B. Which fields, and what a pick fills

1. A sign-in's first step: on a page with no password field, a lone text or email field is the username
   when its type is email, or its name, id, autocomplete, label, placeholder, aria-label or title says
   username, user name, user id, login, login id, email or e-mail (or their French words), and it is not
   a search, newsletter, subscribe, captcha or "forgot" field. Exactly one such field, or the page gets
   nothing.
2. The words of a field also come from its `title` and `aria-describedby`.
3. A pick fills in the focused field's form: the username and password of that form when it has a
   password, the username alone when it has none (the first step), and the whole frame as today when
   the field is in no form.
4. Readonly and disabled fields are never the target of a fill.

## C. Saving

1. The save prompt shows again on each page of the tab, of the same site, for two minutes after the
   send, until the person answers or closes it (a sign-in that goes through redirects or a "Signing
   in…" page no longer loses it).
2. A two-step sign-in joins its username and password when both are of the same registrable site and the
   same host, or a host and its parent (login.x.com then x.com, a site and its www), for as long as the
   offer is kept. Two subdomains of the site (accounts.x.com then mail.x.com) are joined only when the
   second step comes within a minute of the first: where the name is not on the Public Suffix List they
   may be two people's, and a minute is too short to be on the other's page by chance.
3. A send with no username is never offered as a new login. A password alone (a second step that lost
   its first, a change of password with no username field) updates the site's login whose password was
   the form's current password, when that is exactly one login the person may edit; otherwise nothing
   is offered (a site's one login is not a reason to overwrite it).
4. Usernames are compared without regard to case.
5. Forms and buttons inside open shadow roots are seen: the send of a form in a shadow root counts, and
   formless capture looks through shadow roots.
6. Only trusted events count as a send (`isTrusted`); a page's own `dispatchEvent` or `click()` doesn't. A trusted
   Enter in a sign-in field arms the send as a press on a button does, for a page that answers Enter with a script
   click on its own button.
7. A prompt saves or updates what it showed. The background notes which offer (its kind and when it was sent) the prompt was
   served, and an answer for any other is refused. A form sent while the prompt is on show replaces the offer and takes the
   prompt's right to answer with it (a person who typed a wrong password and sent it again means the second): the prompt
   that was up answers nothing, and a new one is shown for the new offer.

## Left for later

- Saving while the vault is locked (Bitwarden queues it): Kemlock keeps no clear credentials while
  locked, by design; the owner decides.
- Detecting a send from the network (webRequest status codes, `form.submit()` with no event): needs a new
  permission.
- Closed shadow roots (`chrome.dom.openOrClosedShadowRoot`, Chrome only), and drawing a frame's menu in
  the top frame (small sign-in iframes clip it).
