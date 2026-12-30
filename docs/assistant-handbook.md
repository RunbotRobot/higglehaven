# Assistant handbook

The exact steps for what a person might ask an assistant how to do, in the words
and pictures the app shows. An assistant reads this before answering a "how do I"
question, and answers from it instead of from memory. `docs/assistant-runbook.md`
says who an assistant is and what it may do; this says how the app works.

Nothing here is read by a shopper, but everything is written the way an assistant
would say it: plain words, short steps, the product's own vocabulary ("lándlet",
always, with the accent).

## How an entry is written

Every entry has the same parts, in this order, so the next chapter can be copied
from this one and a test can check them:

- **A title that is the person's question**, ending in a question mark.
- **Numbered steps.** Each step names the control by the words on it, in quotes
  ("Add product"), or by what it looks like when it has no words (the round logo, the world
  itself). It says what to tap, not where the code keeps it. Where the app's own
  words are not yet spelled the way the product spells them, quote only the part
  that is, so the step stays true when the spelling is fixed.
- **`**You will see:**`** one or two sentences on what changes on screen after the
  last step.
- **`**If something goes wrong:**`** two or three bullets: what commonly goes
  wrong and what to do. Where the app says something, say what it says. Where it
  does not, do not invent: tell the person to read out what they see, and offer to
  pass it to the team (the runbook's "not sure" rule).
- **A controls block** (a fenced block whose first line is `controls` and a mode),
  one control per line as `selector | words`. Every control the steps name is
  listed with the words it must still carry. `scripts/assistant-handbook-lib.mjs`
  checks that the entry's text names each one, and
  `e2e/assistant-handbook-controls.test.mjs` opens the real app at 390x844 and
  fails when a listed control is gone or no longer carries those words. The mode
  is where the control lives: `any`, `shop`, `build` or `sell`, or `sell-row` for a
  button that only exists once one of the seller's own products is opened in "My
  products" (the test uploads one and opens it).

- **Screens built while the app runs** (a button that appears next to each friend,
  say) cannot be listed, because they are not on the page until someone opens them.
  Name them in the steps, keep those steps short, and walk them again when that
  screen changes.
- **A control with nothing written on it** (a pad, a picture): the steps describe what
  it looks like, and its controls line says `(no words)`; the test then checks only
  that it is on the page.

**When you change the interface:** a button you rename, move or remove has to be
fixed here in the same pull request. Find it by its old words or selector in this
file, change the steps and the controls line together, and run
`e2e/assistant-handbook-controls.test.mjs`. If a step is no longer true and you
cannot rewrite it, delete the entry rather than leave it wrong: an assistant with
no entry says it is unsure, which is better than a confident wrong answer.

Money, identity and an account's standing are not explained here. An entry that
touches one ends by sending the assistant to the runbook's hand-off.

## Arriving and your account

### How do I sign up for an account?

1. Tap the round higglehaven logo at the top left (the head of the flower; the word Menu sits beside it until it has been opened once). Tap the Settings petal; at the top of Settings, the first row says "Log in / Sign up" when nobody is signed in; tap it.
2. Tap the "Sign up" tab.
3. Fill in "Username (letters and numbers only)" (the name other people see, so "AdaBuilder": no spaces, dots, dashes or @), "Email" and "Password (8+ characters)".
4. Tick "I confirm I am at least 18 years old". Nobody under 18 can have an account.
5. Tap "Sign up".

**You will see:** the window closes and a "Verify to continue" screen opens: using higglehaven needs proof of being 18 or older, a credit card or a government ID (the entry on verifying, below, covers it). Once that is done the world opens, and the account row at the top of Settings shows the person's username instead of "Log in / Sign up". A verification email is also sent to the address they gave.

**If something goes wrong:**
- The app says "Account created, but the verification email failed to send": the account exists; in their account panel, "Resend verification email" sends it again.
- The app says what is wrong with a field: read it out and fix that field. The sentences are "Enter an email address like name@example.com.", "Use at least 8 characters for your password.", "Enter a name.", "Letters and numbers only: no spaces, dots, dashes or @. Try AdaBuilder." (a name with an underscore or an accented letter is refused with the same sentence) and, when a name or an email is already in use, that it is already taken or registered.
- They closed the sign-in window, or tapped "Log out instead" on the "Verify to continue" screen: the world stays empty with the note "Sign in and complete age verification to continue." and a "Sign in" button under it, which opens the sign-in window again.
- Nothing happens, or the screen looks different from this: ask what they see, and offer to pass it to the team.

```controls any
#auth-tabs [data-auth-view="signup"] | Sign up
#auth-signup-form label:nth-of-type(1) | Username (letters and numbers only)
#auth-signup-form label:nth-of-type(2) | Email
#auth-signup-form label:nth-of-type(3) | Password (8+ characters)
#auth-signup-form .auth-checkbox-label | I confirm I am at least 18 years old
#auth-signup-form button[type="submit"] | Sign up
```

### How do I log in, or get back in if I forgot my password?

1. Tap the round higglehaven logo at the top left (the head of the flower; the word Menu sits beside it until it has been opened once), then the Settings petal, then the account row "Log in / Sign up" at the top. The "Log in" tab is the first one.
2. Fill in "Email" and "Password", then tap "Log in".
3. If they forgot the password, tap "Forgot password?" instead, type their email and tap "Send reset link".
4. The email carries a link. It opens a screen that says "Choose a new password": type one (8 or more characters) and tap "Reset password".

**You will see:** after "Log in", the menu shows their username. After "Send reset link", the app says "If that email has an account, a reset link was sent." (it says the same whether or not the address has an account). After "Reset password", it says "Password reset! You can log in with your new password now." and they log in with the new one.

**If something goes wrong:**
- The email does not arrive: ask them to look in their spam folder, and to check they typed the address they signed up with.
- A wrong email or password: the app says so; try again or use "Forgot password?".
- After several wrong passwords the app says "Too many wrong passwords. You can try again in about N minutes, or use Forgot password." Read the time back: it is how long the lock lasts, and "Forgot password?" is the way in meanwhile.
- The reset link says "That reset link has expired or was already used. Reset links last an hour and work once. Request a new one below.": the screen has already moved to "Send reset link", so they type their email there for a new link. A link from an email that says to confirm the address does the same when old: "If you've already confirmed your email, just log in. Otherwise log in and choose Resend verification email."
- They cannot get in after resetting, or the app says something about their account's standing: do not guess, use the runbook's hand-off.

```controls any
#auth-tabs [data-auth-view="login"] | Log in
#auth-login-form label:nth-of-type(1) | Email
#auth-login-form button[type="submit"] | Log in
#auth-forgot-btn | Forgot password?
#auth-forgot-form button[type="submit"] | Send reset link
#auth-reset-form button[type="submit"] | Reset password
```

### Why am I asked to confirm I am 18, and how do I verify?

1. Using higglehaven requires proof that a person is 18 or older, so a signed-in person who has not given it yet meets a "Verify to continue" screen before anything else: shopping, building and selling all wait for it. It is asked once, not every time. Someone who ticked "I confirm I am at least 18 years old" when they signed up is not asked to tick it again and goes straight to the proof: a credit card or a government ID. Only an account that never ticked it sees the tick first.
2. If the tick is shown, they tick "I confirm I am at least 18 years old" and tap "Continue".
3. On the card step, they enter a credit card. A card is never charged; only its type is checked. Credit cards are only issued to adults, which is why they count as proof of age. Debit, prepaid and gift cards (Apple Cash and Cash App included) are not accepted, because people under 18 can hold them.
4. With no credit card, they tap "Verify with a government ID instead" (the button says "No credit card? Verify with a government ID instead") and follow the steps on the screen that opens. That check is done by the identity service on its own screen, never in the chat.
5. "Log out instead" leaves the screen without verifying.

**You will see:** once verified, the screen closes and they carry on into higglehaven.

**If something goes wrong:**
- The card is refused. The screen says why in plain words (the card has expired, the number or security code does not look right, the bank did not confirm, or it was declined because prepaid, debit and gift cards are not accepted) and always ends with "Nothing was charged". Read the reason back, and offer another credit card or the government ID way in.
- The ID check will not finish, or they are stuck on this screen: do not guess what is wrong with the check or their account, use the runbook's hand-off.
- Never ask for a card number or ID details in the chat.

```controls any
#verify-modal h2 | Verify to continue
#verify-age-step .auth-checkbox-label | I confirm I am at least 18 years old
#verify-continue-btn | Continue
#verify-id-instead-btn | Verify with a government ID instead
#verify-logout-btn | Log out instead
```

### Where is Settings, and what is in each tab?

1. Tap the round higglehaven logo at the top left (the head of the flower; the word Menu sits beside it until it has been opened once), then "Settings".
2. Tabs run across the top: "General", "Shop" and "Build".
3. "General" holds "Units" (Meters or Feet), "Version" and "Show tips while the app opens" (a tick box, on unless they turn it off; it applies on this device only). Everything else is in a closed row called "Account and tax", which they open by tapping it: "Tax paperwork" and "Tax education" (see "Where do I set up payouts and tax forms?"), "Notifications" (a tick box to be emailed when one of their placed products sells out; they always get a notice in the app either way), and, once they are signed in, "Addresses" (see "How do I keep a shipping address?").
4. "Shop" holds "Controls", which reminds them how to walk, look and fly; "Camera", a tick box to ease the camera back to face the way they are walking; "Shipping" ("Dim what cannot ship to me", and "Country I ship to" for someone with no address yet; see "How do I keep a shipping address?"); and "My avatars" and "My animations" once they own any.
5. "Build" is mostly for someone standing in Build mode on their own lándlet: there it starts with "Publish" and "Version history", then two closed rows. Anywhere else it says "Enter Build mode on a claimed lándlet to publish or manage versions." and shows only the two rows. "Higgles and auctions" holds "Redeem higgles", "Where your higgles came from" (each sale, auction payout or grant with its amount and day, newest first with "Show more", and under "Held for now" the commissions kept back and the day each becomes available), "Balance history" (every change to the balance from the day it began, newest first with "Show more": what changed it, the amount with its sign, the balance after and the day) and the auction controls. "Profile, lándlet cap and stock" holds their username (with "Rename"), "Lándlet cap", "Low stock" and "Sold-out markers". Selling has no tab here: the payout account and the shop name are petals in the Sell menu (see "Where do I set up payouts and tax forms?").
6. At the bottom of every tab is "Send feedback".
7. The "×" at the top right closes Settings.

**You will see:** a window with the tab they chose; the tab's name is highlighted.

**If something goes wrong:**
- A setting they describe is not in the tab named here: ask what they see, and offer to pass it to the team.
- Anything about tax figures, amounts or payouts is not for the assistant: use the runbook's hand-off.

```controls any
#settings-btn | Settings
#settings-tabs [data-section="general"] | General
#settings-tabs [data-section="shop"] | Shop
#settings-tabs [data-section="build"] | Build
#settings-feedback-btn | Send feedback
#settings-close-btn | Close
```

### What do "Notices" and "My lándlets" say when there is nothing in them?

1. Tap the round logo at the top left to open the menu, then tap "Notices" or "My lándlets".
2. A person with nothing to read in "Notices" sees "Nothing new. Updates about your products, your lándlet and your account will show up here."
3. A person who has not claimed a lándlet sees, in "My lándlets", "You don't own a lándlet yet. Claim one in Build mode to start building." (The steps for claiming are in "How do I get my own lándlet?".)
4. A notice about a friend request, a friend who accepted, a new message, an assistant's reply, or an order that shipped or was refunded opens what it is about when they tap it: Friends, the assistant window or My purchases. It is marked read as well. Other notices are only marked read when tapped, and notices from before this was added do the same.
5. "My lándlets" also shows a small bar for how much ground they hold: a line such as "You hold 400 m² of the 900 m² you may hold." and the words "The cap grows as your products earn higgles." Read out the numbers on their own screen, because the cap changes.

**You will see:** one plain sentence saying what will appear there. An empty list is not a fault.

**If something goes wrong:**
- The sentence is different from what is described here: ask what they see, and offer to pass it to the team.

```controls any
#notifications-btn | Notices
#my-lands-btn | My lándlets
#my-lands-cap-note | The cap grows as your products earn higgles.
```

### How do I change how my lándlet's name looks?

1. Tap the round logo at the top left to open the menu, then tap "My lándlets". (They need a lándlet of their own: the steps for claiming one are in "How do I get my own lándlet?".)
2. Their lándlet is a row with its name and two buttons under it: "Rename" and "Wordmark". Tap "Wordmark".
3. A window called "Wordmark" opens with their lándlet's name drawn at the top in the look it has now. Under "Lettering" the name is drawn once in each lettering style on offer, and under "Colours" each colour pair is a small button with a swatch and its word (Meadow, Ink, Berry, Sky, Clay, Bark).
4. Tapping a lettering or a colour applies it straight away: the name at the top changes, and it is saved. There is no Save button.
5. "Back to the default look" puts the plain look back. The close button is the cross at the upper right.
6. Everyone who opens the menu on that lándlet sees the name in the chosen look, in the open menu and in "My lándlets". Only the builder who owns the lándlet can change it.

**You will see:** the name at the top of the window changing as they tap, and the same look in the menu afterwards.

**If something goes wrong:**
- A line of text appears saying why a choice was refused, and the previous look comes back. It stays until they close the window, so they can select and copy it. Offer to pass it to the team.
- There is no "Wordmark" button: they have not claimed a lándlet, or they are looking at someone else's. It is only drawn for the builder who owns that lándlet.
- They want their own picture or logo instead of lettering: that is not offered; the choice is a set of lettering styles and colours.

```controls any
#my-lands-btn | My lándlets
#wordmark-modal-title | Wordmark
```

### How do I wear an avatar I bought, or apply an animation?

1. Tap the round higglehaven logo at the top left (the head of the flower; the word Menu sits beside it until it has been opened once), then "Settings", then the "Shop" tab.
2. Under "My avatars", each avatar they own is a row, and the first row is always "Default avatar". Tap "Equip" on the one they want.
3. Under "My animations", tap "Apply" on an animation to use it with the avatar they are wearing, or "Clear" to take it off.

**You will see:** their character in the world changes to the avatar. The row they chose says it is equipped.

**What it does when it moves:** every avatar walks, stands and flies with a simple
motion of its own, so none of them glides. The starting avatar swings its legs and
arms. An avatar that carries no motion of its own gets a small bob and lean. An
avatar that carries its own motion uses that. An animation they apply under "My
Animations" replaces the simple motion, so a bought animation is a different
motion, not the only way to move. Other people see the same.

**If something goes wrong:**
- "My avatars" or "My animations" is not on the tab: they own none yet, so the section is not drawn. Where to buy one is in "How do I buy something?".
- A message says it couldn't equip the avatar: read it out; try once more, then offer to pass it to the team.
- An animation that does not suit the avatar is marked as not matching: the app says so next to it. Read that note out rather than guessing.

```controls any
#settings-tabs [data-section="shop"] | Shop
```

### How do I send feedback about a problem?

1. Tap the round higglehaven logo at the top left (the head of the flower; the word Menu sits beside it until it has been opened once), then "Settings".
2. Tap "Send feedback" at the bottom.
3. A window titled "Submit feedback" shows a picture of what they were looking at. In the box under "Describe what happened (optional)", say what went wrong, in as much detail as they like.
4. Tap "Submit". "Cancel" closes it without sending.

**You will see:** the app says "Thanks! Your feedback was submitted." and the window closes by itself.

**If something goes wrong:**
- It says it couldn't send: read the words out and ask them to try again in a minute.
- They would rather talk it through: they can also leave a message here in the assistant window, and the assistant can pass it to the team.

```controls any
#settings-feedback-btn | Send feedback
#feedback-modal h2 | Submit feedback
#feedback-modal label | Describe what happened (optional)
#feedback-submit-btn | Submit
#feedback-cancel-btn | Cancel
```

### How do I change my password or log out?

1. Tap the round higglehaven logo at the top left (the head of the flower; the word Menu sits beside it until it has been opened once), then tap the "Settings" petal (the gear) and tap the account row at the top of Settings (their username) to open "Account".
2. To change the password, tap "Change password". Fill in "Current password" and "New password (8+ characters)" and tap "Change password" again. This signs them out of every other device, but keeps this one signed in.
3. To log out, tap "Log out".

**You will see:** after a password change, the app says "Your password has been changed. You have been signed out of your other devices." After "Log out", the account row at the top of Settings says "Log in / Sign up" again.

**If something goes wrong:**
- The app says the current password is wrong: they can log out and use "Forgot password?" from the log in screen.
- The same panel also has "Change email" and "Download my data". "Delete account" is permanent and cannot be undone: only describe where it is if asked, and never suggest it. Anything about an account's standing goes to the runbook's hand-off.

```controls any
#auth-change-password-btn | Change password
#auth-change-password-form button[type="submit"] | Change password
#auth-logout-btn | Log out
#auth-change-email-btn | Change email
#auth-export-data-btn | Download my data
```

## Getting around and Shop

### What is higglehaven, and what can I do here?

1. higglehaven is a world you walk around in. The lándlets and products in it
   are made by the people who use it.
2. In "Shop" you walk the world, look at products and buy them.
3. In "Build" you claim a lándlet of your own and fill it with products.
4. In "Sell" you put your own products up for sale.
5. The round logo at the top left (the bud) is the menu. It opens "Shop", "Build"
   and "Sell", your account, "Help", which holds these pages, and "Assistant", which opens the
   assistant window in one tap.

**You will see:** the world, with only the bud on top of it. Tap the bud to see
everything else.

**If something goes wrong:**
- Someone asks about something this does not cover: use the other entries in this
  handbook, and if none fits, say so and offer to pass the question to the team.

```controls any
.mode-nav-btn[data-mode="shop"] | Shop
.mode-nav-btn[data-mode="build"] | Build
.mode-nav-btn[data-mode="sell"] | Sell
#bud-petal-row-help | Help
#bud-petal-row-assistant | Assistant
```

### How do I go between Shop, Build and Sell?

1. Tap the round logo at the top left (the bud).
2. Six petals grow out of it in a ring: "Shop", "Build", "Sell", "Settings", "Help" and "Assistant" (a
   phone held on its side shows five: there is no "Assistant" petal, and "Help" holds "Ask an assistant").
   The place you are in is shaded green, and the flower moves in from the corner a little while it is open so every
   petal is whole on screen. The menu of the place you are in opens below the petals; "Notices" is a
   leaf at the top of that menu, in every place.
3. Tap the place you want. Tapping the place you are already in does nothing more, because its menu
   is already open.

**You will see:** a petal for another place turns green at once and the petals stay out while that
place loads; when it is on screen they fold back into the bud. With the petals out, the menu of the place
you are in is open below them (Build's has "Add product", "Levels", "Tools" and so on; Sell's has "My
products", "Add a product", "Payouts", "Storefront" and "Orders"; Shop's has "Friends", "My purchases", "Cart", "Chat" and "Nearby"). Each place has its own menu, and it is the same every time. "Settings", "Help" and the "Notices" leaf are the same in all three places.

**If something goes wrong:**
- The petals are not there: the bud is folded. Tap the round logo once.
- A tool someone is looking for is not in the menu that opened: it lives in its own place's menu
  (for example "Add product" is in Build's menu, and "Friends" is in Shop's). Go to that place with its petal.
- Tapping the round logo again, or tapping the world, folds everything away: that is expected.

```controls any
.mode-nav-btn[data-mode="shop"] | Shop
.mode-nav-btn[data-mode="build"] | Build
```

### How do I walk around and look around?

1. To walk, put a finger on the left half of the screen and drag it in the
   direction you want to go. The further you drag, the faster you move.
2. To look around, put a finger on the right half of the screen and drag it to turn
   the view. You can do this standing still, and you can do both at once, one thumb
   on each side.
3. Lift your finger and you stop. There are no buttons to find: the world itself is
   the control.
4. On a computer, use the keyboard: W, A, S and D (or the arrow keys) walk, Q and E
   turn, R looks up and F looks down, and double-pressing the space bar takes off or
   comes back down (the flying entry says more). The mouse wheel zooms in and out.
   With a mouse you can also hold the left button on the world and drag to look
   around.

**You will see:** your bird walks or turns as you drag, and the view follows. Every
avatar has a simple motion of its own for walking, standing and flying: the
starting bird swings its legs and arms as it walks, and an avatar you have bought
that carries no motion of its own gets a small bob and lean instead of sliding. An
animation you have applied (see the avatar entry below) replaces that motion.

**If something goes wrong:**
- Nothing moves: a quick tap does not move you, so keep the finger down and drag a
  little further, then try again.
- The view moves when they only meant to walk, or the other way round: the left half of the screen always walks and the right half always looks, whatever the other finger is doing. To look without walking, use the right half; to walk without turning, use the left.
- You want to go up in the air: see the flying entry below.

```controls shop
#app | (no words)
```

### How do I fly, go up and come back down?

1. You start each visit in the air. To come down, double-tap the world: two quick
   taps in the same place. It works while your other thumb is walking or looking,
   so you do not have to stop first. On a keyboard, press T once instead.
2. While you are flying, you fly level: drag on the left half of the screen to fly forward, and the view can look anywhere,
   straight down included, without changing your height. Slide a thumb up or down along the right edge of the screen to rise or sink.
   When you let go you hold your height. On a keyboard, Page Up rises and Page Down sinks, and R and F look up and down.
3. Walk and look by dragging, as usual.
4. To go up again from the ground, double-tap the world again, or press T.

**You will see:** the bird flies level whichever way you look, and a
double-tap switches between flying and standing. At the top of the sky, or as low
as you can fly, a short note says so and you stay there.

**If something goes wrong:**
- You do not rise: you are on the ground. Double-tap the world to fly.
- Dragging at the very edge of the right side moves your height, not the view: drag a little further in to look around.
- A double-tap on a product opens that product instead: double-tap on open ground.
- You cannot find the ground: double-tap the world and let it come down by itself.

```controls shop
#app | (no words)
```

### How do I get back to where I was?

1. When you arrive, look near the top of the screen for a button that says "Go to
   last location". It shows only when the app has a last place on record for you.
2. Tap it. Your bird fades out, comes back above the place you were last, and comes
   down.

**You will see:** the bird reappears above your last spot and settles onto the
ground.

**If something goes wrong:**
- The button is not there: it goes away on its own as soon as you start moving, and
  it does not show when the app has no last place for you. There is no way to bring
  it back until the next time you arrive.

```controls shop
#shop-last-location-btn | Go to last location
```

### How do I look at a product and read about it?

1. Walk or fly to a product somewhere in the world and tap it.
2. A small card blooms beside the product with its name, its price and any notes
   about it (for example that it ships to the United States only, or that it has no
   returns). If the price reads "(shipping included)", it already counts sending the product to the address you saved, and nothing more is added for shipping.
   Where the price is followed by a second amount, as in "$20.70 · $20.00 by bank", the first is the price, which is
   what a card pays, and the second is what the same product costs paid from a bank account (see "How do I pay by
   bank, and what happens next?").
   If the seller wrote a description, the first two lines of it are on the card too; "More" shows
   the whole description and the seller's own rows of details (for example "Material" and "oak").
3. When the product is for sale, the card has a yellow "Add to cart" button: it is the one way to buy (see "How do I buy
   something?"). "More" opens "Rate this product" and "Return policy". If you have turned on "Dim what cannot ship to me" (see "How do I keep a shipping address?"), a product the seller does not send to your country is drawn pale, and its card has no "Add to cart" and says "This does not ship to your country. Choose a different address in Settings to change that."
4. Tap anywhere else in the world, or the cross at the top right of the card, when
   you are done.
5. Without tapping (on a keyboard, or with a screen reader): press N to open the card
   of the nearest product, and N again for the next nearest; Shift and N go back. The
   product's name is read out, and Tab reaches the card's buttons. Escape closes it.
6. Without a keyboard (a screen reader on a phone): tap the round logo at the top left,
   tap the "Shop" petal, then tap "Nearby". The box lists the products within reach, the
   nearest first, each with how far away it is; tap one to open its card.

**You will see:** a small card next to the product, with the world still moving
behind it.

**If something goes wrong:**
- Nothing opens when tapping: you may have tapped the ground beside it. Tap the
  product itself, or move closer.
- The card has no "Add to cart" button: it says why in a line of its own. "Out of stock." and
  "Not for sale." mean it cannot be bought right now, and "You already own this." means it is theirs. A card shows the
  same details and buttons wherever the person stands, so distance is never the reason. "Buying isn't available right
  now. Close this card and open it again in a moment." means the page could not reach the cart: they close the card and
  open it again; if it stays, pass it to the team.
- They look for a "Buy" button: there is none. "Add to cart" and then the cart's own button is how everything is bought.
- "Return policy" tells the person what the seller says about returns, which can
  differ by product. Read it with them, and do not promise more than it says.

```controls any
#product-card-more-btn | More
#product-card-review-btn | Rate this product
#product-card-basket-btn | Add to cart
#product-card-return-policy-btn | Return policy
#bud-petal-shop-nearby | Nearby
```

### How do I buy something?

1. Open the product's card (see the entry above) and tap "Add to cart". The card says "Added to your cart." and an
   "Open cart" button appears under it. There is no separate "Buy" button: everything is bought from the cart.
2. Tap "Open cart" (or open "Cart" from the menu: see "How do I put things in a cart and pay for them together?"). To buy
   just this, tap the button under the list that says "Pay" with the total; to buy more in the same payment, add the other
   products first. A cart of products that cost nothing has a button that says "Get for free": tapping it takes them, and
   nothing more is asked.
3. A product that is sent by post (anything that is not an avatar, an animation or another
   digital good) first opens a small window titled "Where should it go?" with "Name", "Street address",
   "Apartment, suite, etc. (optional)", "City", "State or region", "Postal code" and "Country". Fill it
   in and tap "Continue". Nothing is charged yet, and the order keeps its own copy of the address, so
   changing or removing an address in Settings later does not change an order already made.
4. An avatar, an animation or another digital good is not sent anywhere. Where a small window asks "Enter your ZIP code
   so we can work out sales tax.", type your ZIP code under "ZIP code" and tap "Continue". Nothing is charged yet.
5. A sheet titled "Checkout" shows what you are buying, with one line under the price saying what a refund returns.
   Where the sheet's price reads "(shipping included)", that one price is what the card is charged: there is no separate shipping line.
   Where the sheet has a line that reads "Washington sales tax" with an amount, that tax is added to the price: it is
   charged on an order going to Washington State (for a digital good, where the buyer's ZIP code is there). Prices in the
   world do not include sales tax, and any other order has no such line.
6. Where the sheet shows two rows to choose from, "Pay by card" and a row that starts "Pay by bank", tap one. Paying by bank
   has its own steps (see "How do I pay by bank, and what happens next?"). Where the sheet shows no rows to choose from, it
   goes straight to the card box and paying by bank is not offered for this purchase.
7. Enter your card in the card box and tap "Pay".

**You will see:** when the payment goes through the sheet, the cart and the product's card all close, and one small
panel titled "Purchase complete" rests at the bottom of the screen. It names what was bought ("Garden Bench is yours."),
says what the card was charged ("Your card was charged $20.70.", or "Nothing was charged." for a free product) and says
the next thing: for one avatar, "Wear it now, or later from Settings, on the Shop tab, under My avatars." with a
"Wear it now" button that puts it on at once; for an animation, where to apply it; for something sent by post, "The
seller has your address." and its delivery link (see below). It ends by saying the order is listed in My purchases. It
stays until its "×" is tapped, except that opening another product's card or a menu sheet puts it away when it holds no
delivery link. While it does hold a delivery link, nothing else on the screen can be tapped until its "×" is tapped, so
the link cannot be lost by accident. The product shows under "My purchases".

**If something goes wrong:**
- A sheet titled "Verify to continue" appears instead. It is the adult check: it asks
  the person for proof they are 18 or older (a credit card, or a government ID instead).
  It is shown once, and the tick to confirm they are at least 18 only appears if they never
  gave it when signing up. They tap "Continue" once they have. If it will not complete, use the runbook's hand-off. The
  person can also tap "Log out instead".
- A notice says "Your session ended, so nothing was bought. You were not charged. Sign in again to buy this.": they were
  signed out; they sign in again and tap the cart's "Pay" button again. "Verify your age and add a card before buying. You
  were not charged." means the adult check above is not finished.
- "Where should it go?" says "Add a name." (or a street address, a city, a postal code, a state): the first line still
  missing; they fill it in and tap "Continue". For a product the seller sends to some places only, the window
  says "The seller sends this to" those places (for example "United States only"), offers only their countries, and
  a purchase to another country is refused with "This product ships to United States only, so it cannot be sent to
  that country. You were not charged." (with the seller's own places in place of "United States only").
- The ZIP code window says "Enter a five-digit ZIP code, like 98101.": what was typed is not a ZIP code; they type it
  again and tap "Continue". Closing the window stops the purchase, and nothing is charged.
- "We couldn't work out sales tax for this order just now. You were not charged. Try again in a moment.": the tax for that
  address could not be worked out at that moment. They tap the cart's "Pay" button again shortly; if it keeps happening, pass it to the team.
- They ask why sales tax was added, or why it was not: it is added only where the order goes to Washington State (for an
  avatar, an animation or another digital good, where the buyer is), and it is the line on the sheet, the receipt and the
  order. A refund of an order returns the sales tax charged on it. Whether an amount of tax is right is not for the
  assistant to work out: read back what the sheet or the order shows, and use the runbook's hand-off.
- A notice says "Card payments start at $0.50, and this comes to less. A cart of several products can reach it. You were not charged.":
  a card cannot be charged less than that. They add other things to the cart so the total reaches $0.50, or choose
  something else.
- Today a purchase under $0.50 is not put on a tab: the shopper gets the notice above and is not
  charged. The tab is not switched on, so never promise it. If someone says a window titled "Small purchases" opened, or a
  notice mentions their tab, read back what it says, do not promise anything it does not, and use the runbook's hand-off.
- "You already own this, so it was not bought again. You were not charged.": avatars and animations can only be bought
  once; it is in their purchases already.
- "Your payment went through, but we couldn't finish your purchase yet. Tap "Finish purchase" to try again -- your card
  won't be charged again.": tap "Finish purchase". If it says the order will appear in My purchases once it is
  confirmed, it will; the card is not charged again.
- The cart's row for a product says "The price changed: now $X." and has an "Accept new price" button: the seller changed the price after it went in the cart. Nothing was bought and nothing was charged; they tap "Accept new price" to keep it at the new price, or "Remove".
- The payment fails, the person is charged twice, or they want a refund: that is
  money. Say plainly that you cannot do it yourself, say you are sending it to the
  team, and use the runbook's hand-off.

```controls any
#product-card-basket-btn | Add to cart
#product-card-opencart-btn | Open cart
#checkout-modal-title | Checkout
#checkout-pay-btn | Pay
#verify-modal h2 | Verify to continue
label:has(#verify-age-attest) | at least 18
#verify-continue-btn | Continue
#verify-logout-btn | Log out instead
```

### Where do I choose how to pay, and can I change my payment method?

1. There is no payment method to set in Settings, and nothing saved to change. The choice is made on the "Checkout" sheet,
   each time they buy: tap the cart's "Pay" button, and the sheet shows "Pay by card" and, where it is
   offered, a row that starts "Pay by bank" (see "How do I buy something?").
2. To pay from a bank account, tap the row that starts "Pay by bank" on that sheet; the steps are in "How do I pay by bank,
   and what happens next?". It is chosen again for every purchase.
   Someone who sells on higglehaven may also see a row that starts "Pay from your earnings" (see "How do I pay for something
   from my earnings as a seller?").
3. If the sheet shows no rows to choose from, it goes straight to the card box and paying by bank is not offered for that
   purchase. The usual reason is that the total is under $0.50, which is too small for a bank payment and for a card alike:
   they get a notice that says so and are not charged. Adding it to the cart with other products so the total reaches $0.50
   is the way round.

**You will see:** the "Checkout" sheet with the choice on it, or straight to the card box.

**If something goes wrong:**
- They cannot find "Pay by bank" in Settings or My purchases: it is not there; it is only on the Checkout sheet.
- Paying by bank is off for their account after an earlier bank payment came back: see "How do I pay by bank, and what happens next?".

```controls any
#checkout-modal-title | Checkout
#my-purchases-btn | My purchases
```

### How do I pay by bank, and what happens next?

1. Paying by bank is only there where the "Checkout" sheet shows two rows to choose from (see "How do I buy something?").
   Tap the row that starts "Pay by bank". It shows what the purchase costs by bank and says how much that saves, "which is
   what the card companies charge on this payment." Where the row instead says the saving is "the part of the card
   companies' charge that a card adds to this payment", it is the same choice: paying by bank costs that much less.
2. Type the name the account is in under "Name on the bank account", then tap "Choose your bank".
3. A window from the payment provider opens. Sign in to your bank there, or type the account in. The bank details go
   straight to the payment provider; higglehaven does not see or keep them.
4. Back on the sheet the bank is named (for example "Example Bank ending in 6789") above a paragraph that authorizes the
   payment. Read it, then tap the button that begins "Agree and pay" and names the amount.

**You will see:** a notice titled "Your bank payment is on its way". It says "A bank payment takes up to four business
days. Your order is placed when it arrives." Until then "My purchases" lists it above the orders as "Paying by bank" with
the amount. Where the notice and the row also say "You can use it now. If the payment does not go through, it leaves what
you own.", an avatar or an animation paid for this way can be worn straight away; where they do not say so, it is theirs
when the payment arrives. When the money arrives, a notice says the payment arrived and the order is placed, and it is
then an order like any other.

**If something goes wrong:**
- The sheet shows no rows to choose from: paying by bank is not offered for this purchase. It may not be open yet, or the
  total may be too small for a bank payment. They pay by card. Do not promise when it will be offered.
- The card sheet says "Paying by bank starts at $0.50. A cart of several products can reach it.": this purchase is too
  small for a bank payment. They pay by card, or put it in the cart with other products and pay for the cart by bank.
- They ask why paying by bank costs less: a card payment carries the card companies' charge and a bank payment does not,
  and the sheet names the difference in dollars. The difference is the card companies' charge, or part of it, and not a
  favour from higglehaven. Read back what the sheet shows and do not work a figure out yourself.
- The card sheet says "Paying by bank is off for your account because your bank returned an earlier payment. If your bank
  made a mistake, tell an assistant and it can be turned back on.": an earlier bank payment of theirs came back, and they
  can pay by card meanwhile. If they say their bank made a mistake, that is their account's standing: do not promise it
  will be turned back on, say you are sending it to the team, and use the runbook's hand-off.
- A notice titled "One more step with your bank" says "Your bank account has to be confirmed before it can be paid from.
  Two small deposits arrive in it within one to two business days, and an email brings you a link to confirm them. Your
  payment starts when you do. Nothing is taken from your account before then.": they wait for the email and follow its link.
- "No bank account was chosen. You were not charged." means the bank window was closed without choosing: tap "Choose
  your bank" again. "That bank account can't be used for this payment. You were not charged. Choose another, or close
  this and pay by card." and "We couldn't open your bank's sign-in. You were not charged. Try again in a moment." mean
  what they say.
- "We couldn't confirm your bank payment because the connection dropped. Check My purchases before trying again: if it
  isn't listed there, nothing was started.": they open "My purchases" first, so that it is not paid for twice.
- A notice says the bank payment "did not go through, so you have not been charged and the order was not placed": the
  bank did not pay. A product bought alone can be bought again in Shop; a cart's products are back in the cart. An avatar
  or an animation they were wearing meanwhile "has left what you own."
- An order in "My purchases" says "Cancelled: your bank returned the payment": the money had arrived and their bank
  later took it back, so the order is cancelled, and paying by bank is then off for their account (the second point above).
- A refund, a payment taken twice, or money that looks wrong: that is money. Say plainly that you cannot do it
  yourself, say you are sending it to the team, and use the runbook's hand-off.

```controls any
#checkout-modal-title | Checkout
#my-purchases-btn | My purchases
```

### How do I pay for something from my earnings as a seller?

1. Paying from earnings is only there where the "Checkout" sheet shows a row that starts "Pay from your earnings" (see
   "How do I buy something?"). It is for someone who sells on higglehaven and has money from their sales waiting in their
   balance. Where the sheet shows no such row, it is not offered for this purchase.
2. The row says what the purchase costs paid this way and how much of their earnings can be spent, as in "Pay from your
   earnings: $20.00. You have $30.00 to spend." The cost is what the same purchase costs paid by bank. Tap the row.
   Choosing the row takes nothing.
3. The sheet then says what the button will take, as in "This takes $20.00 of the $30.00 of your earnings that you can
   spend now. No card or bank is charged." The first time, a paragraph under it begins "By paying this way you agree that
   higglehaven takes the amount of this purchase". Read it.
4. Tap the button that names the amount: it begins "Agree and pay" the first time and "Pay" after that, and ends "from
   earnings". Only this button takes the money.

**You will see:** the order's confirmation, which says, for example, "You paid $20.00 from your earnings. No card or bank
was charged." The order is in "My purchases" like any other, and what they can spend from earnings is lower by that amount.

**If something goes wrong:**
- The sheet shows no row that starts "Pay from your earnings": it is not offered for this purchase. It may not be open
  yet, their payout set-up may not be finished (see "Where do I set up payouts and tax forms?"), a product in the cart may
  be one that is paid for by card only, or their earnings may not cover the purchase. They pay by card or by bank. Do not
  promise when it will be offered.
- "Your earnings do not cover this cart right now. You were not charged. You can pay by card or by bank.": what they can
  spend is less than the cart costs. Part of a balance can be waiting, so what can be spent may be less than the balance
  they have in mind. Read back what the sheet shows and do not work a figure out yourself.
- "An earlier payment from your earnings is still being checked. Try again in a few minutes. You were not charged.", or
  "We couldn't confirm your payment from earnings yet. If it went through, the order appears in My purchases within a few
  minutes, and you will not be charged twice. Check there before paying again.": they wait a few minutes and open "My
  purchases" before paying again, so that it is not paid for twice.
- They ask where a refund of something paid this way goes: back to their earnings, never to a card or a bank. A notice
  says the amount "was sent back to your earnings on higglehaven".
- A refund they expected, an amount taken twice, or money that looks wrong: that is money. Say plainly that you cannot do
  it yourself, say you are sending it to the team, and use the runbook's hand-off.

```controls any
#checkout-modal-title | Checkout
#my-purchases-btn | My purchases
```

### How do I gather several things in a cart?

1. Open a product's card (see "How do I look at a product and read about it?") and tap "Add to cart".
   Tapping it again for the same product adds one more. "Open cart" appears under it and opens the cart in one tap.
2. To see the cart at any other time, tap the round higglehaven logo at the top left ("Account menu"), make sure you are in Shop, and tap
   "Cart" in the stem of leaves. Things are grouped by seller. Each has "+" and "−" to change how many, and
   "Remove" to take it out.
3. To pay for everything in one payment, tap the button under the list that says "Pay" with the total. If anything in
   the cart is sent by post it first asks "Where should it go?", as buying one product does; until then the cart may say
   "Total shown once we know where it is going." The "Checkout" sheet then opens for the whole cart and is paid like one
   product (see "How do I buy something?"). Where sales tax applies, the sheet shows it as one "Washington sales tax"
   line for the whole cart.
4. Where the cart shows a line that starts "One card charge per payment" with an amount taken off, the cart is one
   payment, so the card companies' flat charge is paid once and not once for each product; the total under it is what a
   card pays. Where a row starts "By bank", that is what the whole cart costs paid from a bank account.

**You will see:** the card says "Added to your cart." A cart holds up to 20 different products.
Someone who has added nothing sees "Your cart is empty. Tap a product in Shop mode and choose Add to cart to gather things here."

**If something goes wrong:**
- The card has no "Add to cart" button: the card's own line says why (out of stock, not for sale, already owned, or that
  buying is not available right now).
- "A cart holds up to 20 different products. Remove one to add another." means the cart is full.
- An avatar or an animation can go in the cart too, one of each: the cart keeps it at one (its line in the cart has "Remove" and no plus or minus), and tapping "Add to cart" on one that is already there says "This is already in your cart." One the person already owns shows "You already own this." on its card and has no "Add to cart".
- The "Pay" button is greyed and says "Fix the products marked above, then you can pay.": a product in the cart
  cannot be bought as it stands, and its own row says why (for example "Sold out." or "Not for sale right now."). They
  take it out with "Remove", and the button comes back. A row that says "The price changed" has an "Accept new price"
  button instead: tapping it keeps the product in the cart at the new price.
- After paying for something sent by post, the "Purchase complete" panel shows a link for each product in a box under
  its words, to confirm it arrived. The links are shown once, so they copy them then; the panel stays, and nothing else
  can be tapped, until its "×" is tapped. Someone who says the screen stopped answering after a purchase is looking at
  this panel: they copy the link, then tap its "×".
- The payment fails, they are charged twice, or they want a refund: that is money. Say plainly that you cannot do it
  yourself, say you are sending it to the team, and use the runbook's hand-off.

```controls any
#account-menu-toggle | Account menu
#bud-petal-shop-basket | Cart
#product-card-basket-btn | Add to cart
```

### Where are the things I bought, and how do I rate a seller?

1. Tap the round higglehaven logo at the top left (the head of the flower; the word Menu sits beside it until it has been opened once) ("Account menu"). Six petals open around it ("Shop", "Build", "Sell", "Settings", "Help" and "Assistant"; five on a phone held on its side, without "Assistant"), and (in Shop) a stem of leaves opens below the petals with "Notices", "Friends", "My purchases", "Cart", "Chat" and "Nearby".
2. Tap "My purchases".
3. Each purchase has a "Rate this seller" button and a "Rate this product" button. Tap one to rate
   the seller or the product for that purchase. Once given, the rating shows under the purchase
   with buttons to edit or delete it.
4. When the seller has sent a physical order, its row says "Shipped" and, if the seller gave them, the carrier and
   "Tracking" number as plain text you can select and copy.
5. Each purchase also shows "Order" and a short code. The same code follows higglehaven on the buyer's card
   statement, so a charge on the statement can be matched to the purchase.
6. Where an order was charged sales tax, its amount reads as the price and then the tax, for example
   "$19.99 + $2.11 Washington sales tax", and the emailed receipt has a line "Washington sales tax" with the amount.
7. An order paid from a bank account reads "paid by bank" after its amount and, where paying by bank cost less, how much
   was saved, named as the card companies' charge or as part of it (for example "$20.00 paid by bank (you saved $0.70 of
   the card companies' charge)"). The emailed receipt says "Paid by bank." and the same saving.
8. Where the list starts with "On your tab" and an amount, those are small products bought on a tab: they are yours
   already and nothing has been charged for them yet. Each is listed with its price, and the line under them says when the
   card is charged.

**You will see:** a list of what you bought. Someone who has bought nothing yet sees
"You haven't bought anything yet. Tap a product in Shop mode to buy it, and your orders will be listed here."

**If something goes wrong:**
- The list is empty but they remember buying: ask which account they are signed in
  as; another account would have a different list. If it still looks wrong, use the
  runbook's hand-off, because a missing purchase is a money question.
- Rating a seller is for after they have had the product, so it is offered here, not at
  checkout.

```controls any
#account-menu-toggle | Account menu
#my-purchases-btn | My purchases
#my-purchases-empty | You haven't bought anything yet. Tap a product in Shop mode to buy it, and your orders will be listed here.
```

### How do I keep a shipping address?

1. Tap the round higglehaven logo at the top left, then "Settings", then the "General" tab, and open the closed row "Account and tax". "Addresses" is inside it, and is there once you are signed in.
2. "Add an address" opens a form with "Name", "Address", "Apartment, suite or unit (optional)", "City", "State or region", "Postal code" and "Country". Nothing in it is filled in to begin with. Tap "Add address" to keep it; the first one is the default.
3. Each address shows a "Default" mark on the default one, and "Edit", "Make default" and "Remove". "Remove" asks "Remove this address?" first, in its own window, and the default passes to the oldest one left. You can keep up to ten.
4. "Dim what cannot ship to me" is on the "Shop" tab of Settings, under "Shipping". It is off until you tick it. With it on, a product the seller does not send to your country is drawn pale in the world, and its card says so and has no "Add to cart". Your country is the one on your default address. With no address, choose one under "Country I ship to" on the same tab instead.

**You will see:** the address under "Addresses" with "Default" on it; after you tick "Dim what cannot ship to me", products that do not ship to you look pale.

**If something goes wrong:**
- A line in the form is refused: it names the field and says what is wrong ("Country is required", a postal code that does not look right for the country, a state for the United States, Canada and Australia). Read it out and have them fix that field; what they typed stays.
- "You can keep up to 10 addresses. Remove one to add another." they have the most; remove one first.
- An address is never read by anyone but its owner, and by the buyer and the seller of the one order it was used for. Do not ask for one in the chat, and do not read one back.
- A product is not dimmed when they expect it to be: it may ship to their country, or they have no address and no country chosen yet, or the tick box is off. Ask what they see before saying which.

```controls any
#settings-btn | Settings
#settings-tabs [data-section="general"] | General
#settings-tabs [data-section="shop"] | Shop
```

### How do I leave a review for a product?

A product is rated from a purchase: one rating for each thing someone bought.

1. Open the account menu and tap "My purchases", then tap "Rate this product" under the purchase.
2. Choose a rating from 1 to 5 stars (5 is chosen to begin with), add a comment if you want (it is
   optional), and tap "Save product rating".

The product's card also offers "Rate this product" (under "More") when that person has a purchase
of that product they have not rated yet; it opens a sheet titled "Review this product". They tap a
rating, write a comment if they want, and tap "Post review". If they have no unrated purchase of it,
the card does not offer it.

**You will see:** the rating shown under the purchase and on the product.

**If something goes wrong:**
- No "Rate this product" button on a purchase: it is already rated, was refunded, or the product
  has since been removed. They can edit or delete a rating they gave under that purchase.
- A product they never bought cannot be rated.
- The review sheet on the card says to choose a star rating from 1 to 5: tap one of the star choices;
  to back out, tap "Cancel".

```controls any
#product-card-review-btn | Rate this product
#product-review-modal-title | Review this product
#product-review-save-btn | Post review
#product-review-cancel-btn | Cancel
```

### What are the glowing orbs, and what if I hit the limit?

1. Glowing orbs float around the world. Walk through one to collect it.
2. A short word shows beside the round logo at the top left (the Account menu button) for a few seconds
   and goes by itself. It says how many free credits you hold now, for example "1 credit" or "3 credits".
   Tap it while it shows to read what you collected: a free credit that turns a short video into a 3D
   model for your lándlet, the same number, and where to use one (in Build, when you add a product from a
   short video).
   To ask an orb what it is without collecting it, tap it in the world: a card opens saying what an orb is,
   that walking through it collects it, and how many you can collect (for example "You can collect up
   to 20 orbs every 15 minutes."). Tapping never collects an orb.
3. There is a limit on how many you can collect in a short time. When you reach it, the word
   "Orb limit" shows beside the logo. Tap it to read how many you can collect and in how long you
   can collect more, for example "You can collect up to 20 orbs every 15 minutes. Try again in
   about 7 minutes." The numbers can change, so go by what your own screen says.

**You will see:** a short word beside the round logo when you collect an orb, saying how many credits you now hold, and, when you reach
the limit, the word "Orb limit" that stays until you have opened it and closed it again.

**If something goes wrong:**
- "Orb missed" beside the logo: tap it to read why. Usually "Someone else collected that orb just
  before you." Another person got there first. Try the next orb.
- "Offline" beside the logo: tap it. "Can't collect orbs right now. You appear to be offline."
  Their connection has dropped. Ask them to check it and try again.
- To dismiss one of these, tap its word to open it, then tap the small cross at the top right of
  what opened.

```controls any
#account-menu-toggle | Account menu
```

### How do I chat with people nearby?

1. Tap the round logo at the top left (the bud), then tap the "Shop" petal (Shop's own menu opens
   with it; "Chat" is in it), then tap "Chat". A small chat box opens
   with a cross at its top right to close it.
2. Type in the box that says "Say something nearby…" and tap "Send".
3. People close to you see it. Their messages show in the same box.
4. If you have muted someone, "Muted" with a number shows above the box. Tap it to
   see who.

**You will see:** your message appears in the box, and messages from people near you
appear in the same box. With nobody having spoken yet the box says: Nobody has said anything nearby yet. What you type here is seen by people close to you.

**If something goes wrong:**
- The box says chatting opens once their ID is verified: nearby chat, like direct
  messages and voice, is only for people whose age and identity the app has checked.
  Do not explain the rules: if they want to know how to get verified, use the
  runbook's hand-off.
- Someone is bothering them: they can mute that person from the box. For harassment,
  use the runbook's hand-off.

```controls any
#bud-petal-shop-chat | Chat
#shop-nearby-chat-input | Say something nearby
#shop-nearby-chat-panel button[type="submit"] | Send
#shop-nearby-chat-muted-toggle | Muted
```

### How do I talk to people nearby by voice?

1. Tap the round logo at the top left (the bud), tap the "Shop" petal, tap "Chat", and tap the
   microphone button in the box that opens. Its label reads "Unmute microphone" while you are
   muted.
2. Your phone asks for permission to use the microphone. Allow it.
3. The button shows what your microphone is doing right now. Tap it again to mute
   yourself. While your microphone is on, the logo says "Mic on": tap that to get back
   to the box.
4. People close to you can hear you, and you can hear them; voices get quieter the
   further away they are.

**You will see:** the button changes to show you are unmuted, and again while you
are speaking.

**If something goes wrong:**
- The box says chatting opens once their ID is verified, with no microphone button: like nearby chat, voice is only for people whose age
  and identity the app has checked. Use the runbook's hand-off if they ask how to
  get verified.
- The button shows the microphone is blocked: the phone's own settings are stopping
  it. They need to allow the microphone for this site in their browser's settings.
  You cannot do that for them.

```controls any
#shop-voice-btn | microphone
```

### How do I add a friend and send them a message?

To offer friendship to someone standing near you in Shop: tap their avatar, then
"Send request" in the box that asks. Nothing to type. (If you change your mind, "Not now".)

To add someone who is not nearby:

1. Tap the round higglehaven logo at the top left (the head of the flower; the word Menu sits beside it until it has been opened once) ("Account menu"), then "Friends" (it is in Shop's menu, so be in Shop first).
2. Tap "+ Add friend". A small box asks for the friend's name. Type it exactly as
   their name is written, then tap "Save".
3. They get your request. When they accept, they show in your list.
4. To write to an accepted friend, tap "Message" beside their name, type in the box
   that says "Message…" and tap "Send".

**You will see:** your friend's name in the list once they accept, and a thread with
your messages when you tap "Message". Until then the panel says "No friends yet. Tap + Add friend to invite someone by name."

**If something goes wrong:**
- The panel says there is no one by that name: the name has to match exactly. Ask
  them to read it out from their own screen.
- A request for you shows with "Accept" and "Decline" buttons.
- To stop hearing from someone, tap "Block this person" in their thread. They are
  not told. For anything worse, use the runbook's hand-off.
- Like chat and voice, messages are only for people whose age and identity the app
  has checked.
- "Show map" in the Friends panel draws a picture of the whole world: a green dot marked "You"
  and a blue dot with the name of each friend who is in the world right now, where their avatar
  stands (not their lándlet). It is a picture only: tapping a dot does nothing, so to get to a
  friend, read the line under their name in the Friends panel. It says how far and which way from
  where you are looking, like "340 m, ahead and to the left", or "Not in the world right now" for a
  friend who is not here (or is flying). With no friend in the world, the map says: None of your
  friends are in the world right now. There is no way
  yet to search for a lándlet, a builder or a product by name; Nearby lists only products close by.

```controls any
#account-menu-toggle | Account menu
#friends-btn | Friends
#friends-add-btn | + Add friend
#friends-map-btn | Show map
#friends-panel-empty | No friends yet. Tap + Add friend to invite someone by name.
```

### How do I talk to an assistant?

Anyone who has got past the adult check (a credit card or a government ID, either one) can talk to an assistant. There is no extra ID check for help; the government ID is only needed for messages and voice between friends.

1. Tap an assistant's bird in the world, or tap the round logo (the bud), then the "Assistant" petal.
   (A phone held on its side has no "Assistant" petal: tap "Help", then "Ask an assistant".)
2. A small window opens once your earlier messages are in it (a moment after the tap, while the
   "Assistant" petal or the bud shows it is working). Type in the box that says "Ask a question…" and tap "Send".
3. An assistant answers there. Keep going in the same window.
4. To tuck it away without ending the chat, tap the minus at the top right of the
   window ("Minimise"). While it is tucked away the little bud in the corner shows
   the assistant's name, with a dot once they have replied. To bring it back, tap
   that name beside the bud (one tap, and the conversation opens at the newest
   message), or tap the bud, then "Assistant". To end the chat, tap the cross ("End the conversation
   and close").

**You will see:** a window at the bottom of the screen with your message and the
assistant's replies, each labelled with who wrote it.
The message box starts one line tall and grows as you type, up to about five lines. On a phone the keyboard's Enter key starts a new line, and "Send" sends; with a computer keyboard, Enter sends and Shift+Enter starts a new line. A message can be up to 280 characters, and the window says so when you reach it.

**If something goes wrong:**
- The window opens and says "We couldn't load your conversation. Check your connection and try
  again." with a "Try again" button: nothing is lost, the messages are just not loaded yet.
- No assistant is free: the window says so, and the message waits in line. It is
  answered when one is free.
- The assistant is on shift but somewhere else in the world: a line at the top of the window says which lándlet she is standing on, with a "Take me there" button that walks them to her. The line is not shown when she is close by or off shift.
- To stop an assistant from contacting them, tap "Block" in the window.
- Assistants are AI helpers, and the window says so. They cannot do anything to an
  account; for money, an account's standing, or a report about someone, they send it
  to the team.

```controls any
#bud-petal-row-help | Help
#assistant-chat-input | Ask a question
#assistant-chat-send | Send
#assistant-chat-minimize | Minimise
#assistant-chat-close | End the conversation
#assistant-chat-block | Block
```

## Build

### How do I get my own lándlet?

1. Tap the round logo at the top left (the bud). Six petals grow out of it:
   "Shop", "Build", "Sell", "Settings", "Help" and "Assistant". Tap "Build".
2. The first time, a sheet opens with the title "Claim a lándlet" and a small map.
   Green squares are "Available", grey are "Claimed", blue is "Water".
3. Tap an available green square on the map. The line under the map names it and
   its size, and the "Claim" button turns on.
4. Tap "Claim". The sheet closes and you are standing on your own lándlet.

**You will see:** the sheet goes away and you are standing on your own lándlet. The
top left is the small round bud with the higglehaven logo: tap it and it unfolds.
"Add product", "Levels" and "Tools" are inside it: tap the Build petal to see them (the bud opens on the menu of the place you are in, and each place keeps its own tools in its own menu). "Undo" and "Redo" are two small arrows in a row at the top right of Build, always there, greyed until there is something to take back.

**If something goes wrong:**
- The line under the map says "No lándlets are ready to claim yet — check back
  again shortly." Tap "Refresh" after a moment. If it stays that way, offer to
  pass it to the team.
- The "Claim" button stays off: nothing is chosen yet. Tap a green square first.
- The sheet says you can only claim one lándlet. Choose carefully before tapping
  "Claim".

```controls any
.mode-nav-btn[data-mode="build"] | Build
#claim-modal h2 | Claim a lándlet
#claim-confirm-btn | Claim
#claim-refresh-btn | Refresh
```

### How do I add a product to my lándlet?

1. In Build, tap the small round bud with the higglehaven logo at the top left,
   then the Build petal, then tap "Add product". The whole list of products opens
   at the bottom, in a new random order each time, so nothing is first because of
   its name or because it was used lately.
2. Scroll the list, or type in the "Search" box, which shows only the products that
   contain what was typed. "All", "Products" and "Bundles" on the same row narrow it
   to everything, single products or saved bundles. A "Prompt" tab (describing what
   you want in words) is there only once building from a prompt is switched on;
   until then the list is all there is.
3. Tap a product's name. The list closes and the top of the screen says "Tap a spot
   to place" and the product's name.
4. Tap the ground where you want it. On a keyboard, press Enter instead: it places the
   product where the camera is looking, in the middle of the screen.

**You will see:** the product stands where you tapped and is already selected, with a
small card beside it that has "Copy", "Delete" and "More", and three rings and three arrows around it.

**If something goes wrong:**
- The search finds nothing: the list says No products match what they typed, and then: Try fewer letters, or clear the search to see everything.
- Changed your mind before tapping the ground: the "Add product" petal in the bud
  now reads "Cancel placing". Tap the bud, then the Build petal, then that.
- The product is not where you wanted. It is selected, so drag it (below), or tap
  tap the "Undo" arrow at the top right to take it back.
- Nothing seems to happen when tapping the ground: ask what the top of the screen
  says, and offer to pass it to the team if it does not explain.

```controls any
#add-item-btn | Add product
#catalog-search-input | Search
.search-scope-btn[data-search-scope="both"] | All
.search-scope-btn[data-search-scope="products"] | Products
.search-scope-btn[data-search-scope="bundles"] | Bundles
#undo-btn | Undo
```

### How do I look around my lándlet from a keyboard?

1. Open Build. The keys work whenever you are not typing in a box or have a window
   open in front of the view.
2. Press W, A, S and D (or the arrow keys) to slide the view forward, left, back and
   right over your lándlet.
3. Press Q and E to turn the view around what it is looking at, and R and F to tip
   it down and up.
4. Press Page Up to zoom in and Page Down to zoom out. When you want to place
   something, use "Add product" as usual.

**You will see:** the view moves smoothly while a key is held and stops when you let
go. It stops at the edge of how far you can go and never turns upside down.

**If something goes wrong:**
- Nothing moves: a box or a window is open and has the keys. Close it, or press
  Escape, and try again.
- You can move the view, move and turn the selected product, and delete or undo by
  key so far: picking and placing products still need a mouse or a touch screen for now.
  With a product selected, Shift with the arrow keys moves the product instead of the view.

```controls build
#add-item-btn | Add product
```

### How do I move a product?

1. Tap the product. It gets three rings and three straight lines with an arrow at each end
   (red, green and blue), and a small card beside it. The rings turn the product and the
   arrows move it.
2. To move it along one line only, drag one of the arrows: red and green slide it across the
   ground, blue lifts and lowers it. Or put a finger in the middle of the product and drag. It slides along the ground under your
   finger, staying at the same height. If you start the drag on empty ground
   instead, the view turns and the product stays put.
3. Let go where you want it. It saves by itself.
4. To move it one small exact step, tap one of the arrows (a quick tap, without sliding your
   finger): it moves a tenth of a metre, or a quarter of a foot, the way that arrow points. Red and
   green steps go across the ground, blue lifts or lowers it. A bundle steps the same way, all
   together. On a keyboard, hold Shift: Shift with the arrow keys slides the
   selected product a small step, Shift with Page Up and Page Down lifts and lowers it,
   and Shift with Q and E turns it.

**You will see:** the product follows your finger and stays where you leave it.

**If something goes wrong:**
- It will not go any further: it has reached a limit and the app stops it there,
  saying so at the top of the screen. If the message is about how high or how deep
  the lándlet goes, see the levels entry below.
- You want to line it up with something nearby: tap "More" on the card beside the
  product, then "Snap" so it is yellow. A dragged product then lines its edges and
  middle up with products close to it.
- Wrong spot: tap the "Undo" arrow at the top right.
- You want to place it exactly: tap an arrow beside the product. Each tap slides it one small step (a tenth of
  a metre, or a quarter of a foot) the way that arrow points, along the product's own direction, so sliding
  along a turned wall is one tap; the blue arrows raise or lower it. Tap "More" on the card to read its
  height, beside the word "Height". At the edge of the lándlet a tap (or a drag)
  simply stops: the product rests against the edge and no line appears, because the edge can be seen. If any other
  tap does nothing, a line says why: the floor, or something in the way.
- A note says "Part of this is off your lándlet. Move it back to keep editing it.": the product reaches past the
  edge of the lándlet. Drag it back inside. A save can also say "That's past the edge of this lándlet."

```controls build
#toggle-snap | Snap
```

### How do I turn a product?

1. Tap the product. Three rings appear around it (and three arrows, which move it instead),
   and a line on the card reads the angles.
2. Drag the blue ring to turn the product flat, like a record on a turntable. The line
   calls this "Turn".
3. To tip it over instead, drag the red ring (tips it one way) or the green ring (tips it the
   other way). The line calls these "Tilt red" and "Tilt green". To type an exact number instead,
   tap "More" on the card and use "Angles".

**You will see:** the product turns as you drag, and the line on the card shows how far.

**If something goes wrong:**
- It turned the wrong way or too far: tap the "Undo" arrow at the top right.
- You want an exact angle: tap "More" on the card beside the product, and type the angle in degrees under
  "Angles": "Turn", "Tilt red" or "Tilt green" (the same three the line reads). An empty or invalid
  number is put back as it was.
- A bundle says "This bundle is too big to turn any further here." It cannot turn
  more without leaving your lándlet. Move it first, or turn it the other way.

```controls build
#item-card-more-btn | More
```

### How do I copy a product?

1. Tap the product, then tap "Copy" on the card beside it. The top of the screen says
   "Copied 1 product".
2. Tap the bud, then the Build petal, then "Tools", then "Paste" (it is only listed once something is
   copied). With the product still selected, the copy appears
   right on top of it.
3. To put the copy somewhere else instead, tap empty ground first so nothing is
   selected, then tap "Paste" the same way. The top of the screen says "Tap a spot to paste 1
   product": tap the ground where it should go.
4. The copy is selected, so drag it to place it exactly.

**You will see:** a second product, the same as the first.

**If something goes wrong:**
- Changed your mind about where to paste: the "Add product" petal in the bud now
  reads "Cancel placing". Tap the bud, then the Build petal, then that.
- Wrong spot: tap the "Undo" arrow at the top right.

```controls build
#copy-item | Copy
#paste-btn | Paste
```

### How do I remove a product, or get it back?

1. Tap the product.
2. Tap "Delete" on the card beside it. On a keyboard, press Delete or Backspace
   with the product selected instead.

**You will see:** the product disappears at once. There is no "are you sure" for a
single product.

**If something goes wrong:**
- It was a mistake: tap the "Undo" arrow at the top right, straight away and it comes back. On a keyboard, press Ctrl and Z (Cmd and Z on a Mac), and Ctrl, Shift and Z to redo.
- It is gone and "Undo" no longer brings it back: products taken off by the world
  itself (for example because their seller was suspended) wait under "Removed products".
  Tap the round logo, the Build petal, then "Tools": "Removed products" is in that sheet, and it only shows
  while something is waiting (it then reads "Removed products" with the number in brackets). Tap it to see
  the list. If it is not there, offer to pass it to the team.
- They want to see where something stood: "Faded products" in the same "Tools" sheet (see "How do I see
  products that are not live?").

```controls build
#delete-item | Delete
#undo-btn | Undo
#pending-restoration-btn | Removed products
```

### How do I see products that are not live?

1. Tap the round logo at the top left, the Build petal, then "Tools", then "Faded products".
2. Everything that is not live on their lándlet (sold out, removed, taken off by a suspension) now shows as a
   faint copy of itself where it stood. Tap "Faded products" again to hide them.
3. Tap a faint product to open the "Removed products" list at its row, when it was removed.
4. A priced product whose seller has not finished setting up payouts is also drawn faint on a builder's own lándlet, where it stood (it is "not on sale yet", so it is not offered for placing and shoppers do not see it); it is solid again by itself once the seller's payouts are complete.

**You will see:** faint, see-through copies in the places those products stood; the button reads as switched on
while they show. Only the builder sees them, never a shopper, and the choice is remembered.

**If something goes wrong:**
- Nothing fades in: nothing on their lándlet is out of stock or removed right now. That is not a fault.
- A product with no model to show is drawn as a faint outline carrying its name.

```controls build
#toggle-ghosts | Faded products
```

### How do I undo a mistake, or redo it?

1. In Build, tap the "Undo" arrow in the small row at the top right. It is always there and greyed
   until you have done something. The last thing you did is taken back: a move, a turn, an add, a removal.
2. Tap it again to go back further.
3. If you went too far, tap the "Redo" arrow next to it to put things back. It is greyed until you have undone something.

**You will see:** the product jumps back to how it was. "Redo" stays greyed until you have
undone something. A screen reader says "Undone." or "Redone.", and "Nothing to undo." or
"Nothing to redo." for the keys Ctrl+Z and Ctrl+Y when there is nothing to do.

**If something goes wrong:**
- "Undo" is greyed out: there is nothing to take back yet (or an edit is still being saved; wait a moment).
- "Redo" is greyed out: there is nothing to put back; it wakes after an "Undo".

```controls build
#undo-btn | Undo
#redo-btn | Redo
```

### How do I select several products at once?

1. Tap the bud, then the Build petal, then "Tools", then "Multi-Select". The sheet goes away and the bud
   says "Selecting" while it is on. Before anything is chosen, the "Brush" slider
   is in the Tools sheet: tap the bud, the Build petal, then "Tools" again to change it.
2. Tap each product you want, or drag across several: the slider sets how wide the
   sweep is. Once something is chosen, the slider is on the card beside the
   chosen products, so you can change the sweep without leaving them.
3. The card beside the products says how many are chosen, for example "2 products
   selected".
4. Tap the bud, the Build petal, "Tools", then "Multi-Select" again when you want to go back to
   choosing one product at a time. The bud says "Menu" again.

**You will see:** the same card as for one product, with "Copy", "Delete" and the rest acting
on all of them; and a drag that starts on any chosen product moves all of them together.

**If something goes wrong:**
- Some buttons on the card are greyed out, such as "Trim": they work on one product at
  a time.
- The card, with its count and the slider, only shows once something is chosen.

```controls build
#toggle-multiselect | Multi-Select
#multiselect-brush-size-input | brush
```

### How do I make a bundle, and use it again?

1. Select two or more products (see the entry above).
2. Tap "Bundle" on the card that opens beside them. They become one thing: one box around them,
   moved and turned together. Choosing several products ends when you tap "Bundle", so the new bundle
   has its rings and arrows on it at once.
3. To keep it for later, tap "Save bundle", give it a name, choose whether
   "Anyone can place this bundle" or "Only you can place this bundle", and tap
   "Save".
4. To use a saved bundle, tap the bud, then the Build petal, then "Add product", then
   "Bundles", and tap its name.
5. To split one apart, select it and tap "Unbundle".

**You will see:** after "Bundle" the buttons "Unbundle" and "Edit" appear. After
"Save", a saved bundle is in the "Add product" list under "Bundles".

**If something goes wrong:**
- The app says "Still saving your products. Try Bundle again in a moment." Wait a
  few seconds and tap "Bundle" again.
- "Edit" on a saved bundle changes every copy of it, and only the person who
  saved it can do that. Anyone else can tap "Unbundle" and keep their own.
- Undo does not put a bundle back together after "Unbundle", and it does not split one after
  "Bundle". It undoes the last move or change before that. To bundle the products again, select
  them and tap "Bundle".

```controls build
#group-item | Bundle
#save-bundle-item | Save bundle
#ungroup-item | Unbundle
#edit-bundle-item | Edit
#bundle-name-save-btn | Save
label:has(#bundle-name-share-public) | Anyone can place this bundle
label:has(#bundle-name-share-private) | Only you can place this bundle
```

### How do I build up or dig down to another level?

1. Tap the round higglehaven logo button at the top left (labelled Menu until it has been opened once), then the Build petal, then "Levels". A sheet
   opens that says which level you are on: "You are on Ground" when you are on the
   ground level.
2. Tap "Build level above" to add a level over the one you are on, or "Dig Level
   Below" to add one underneath. The button shows in brackets how much space the
   new level uses.
3. Once you have a level besides Ground, two small arrows ("Level up", "Level down") appear to move
   between levels; with only Ground there is nowhere to go, so they are not drawn. The sheet says
   which level you are on.
4. On a level above or below the ground, "Remove this level" appears. It removes
   that level.
5. The "×" at the top right of the sheet puts it away. It stays open while you move
   between levels, so you can read what the app says after each tap.

**You will see:** the world shifts to the new level and the level's name on the sheet changes.

**If something goes wrong:**
- The app says "That's as high as this lándlet goes. Use Build level above to
  build higher." or "That's as deep as this lándlet goes. Use Dig level below to
  go deeper." It means a product has hit the top or bottom level you have.
- "Build level above" or "Dig level below" is greyed out and the sheet says "A new level takes
  ... and you have ... left. The cap grows as your products earn higgles.": a new level would take
  more of the lándlet cap than is left. Nothing is sent when it is greyed. Read the sentence out with
  the person and do not promise more than it says; if allowances are the question, use the runbook's
  hand-off.
- A level that is refused after a tap: the app says why in words. Read it out and do not promise more
  than it says.
- "Remove this level" takes the products on that level off your lándlet. Say so
  before the person taps it.

```controls build
#bud-petal-build-levels | Levels
#level-build-btn | Build level above
#level-dig-btn | Dig level below
#level-up-btn | Level up
#level-down-btn | Level down
#level-remove-btn | Remove this level
```

### How do I measure something?

1. Tap the bud, then the Build petal, then "Tools", then "Measure". The bud says "Measuring" while it is
   on.
2. Tap one point: a product's surface or the bare ground. Tap a second point.
3. The top of the screen reads the straight-line distance and how much of it is
   across, along and up, for example "5.83m — Δx 0.55m, Δy 5.80m, Δz 0.00m".
4. Drag either point to adjust it, or tap somewhere else to start a new
   measurement. Turn it off the same way: bud, "Tools", "Measure".

**You will see:** two small markers joined by a dashed line, and the numbers at the
top of the screen.

**If something goes wrong:**
- Nothing is read out: turn "Measure" on first, then tap both points.
- Taps select products instead: "Measure" is off. The bud should say "Measuring".

```controls build
#toggle-measure | Measure
#bud-petal-build-tools | Tools
```

## Sell

### What does Sell mode show, and where is my showroom?

1. Tap the round logo at the top left (the bud). Six petals grow out of it:
   "Shop", "Build", "Sell", "Settings", "Help" and "Assistant". Tap "Sell".
2. Your showroom opens: a small, empty piece of the world with your products
   standing on shelves. A pill at the top reads "Page 1 of 1"; use "Previous page"
   and "Next page" (the two small arrows) when you have more than one page.
3. Nothing covers the showroom: walk around it as you would anywhere. To see your
   list, tap the round logo at the top left (the bud), then the Sell petal, then "My products". Tap "Close"
   (the × at its top right) to put the list away again.

**You will see:** your own products only. Nobody else's products and no real
lándlets are shown here.

**If something goes wrong:**
- "My products" says "No products yet. Tap "Add a product" in the menu to put your first one up for sale."
  You have not uploaded anything yet. The next entry shows how.
- The list is not on screen: it does not open by itself. Tap the round logo at the top
  left, then "My products".

```controls sell
.mode-nav-btn[data-mode="sell"] | Sell
#bud-petal-sell-my-products | My products
#seller-showcase-prev-btn | Previous page
#seller-showcase-next-btn | Next page
#seller-close-btn | Close
```

### How do I put my own product up for sale?

1. In Sell, tap the round logo at the top left (the bud), then the Sell petal, then "Add a product". A
   small window opens under it and asks which way. Tap "Create or upload my own model". The
   window is now called "Create or upload a model".
2. Fill in "Name". Fill in "Price": it starts empty on purpose, so type a number
   in dollars, or 0 for a free product. The line under it says "The product's own price.": for a
   product that ships, shipping is added from the seller's shipping settings and shoppers see one total.
   A price above 0 is saved either way, but the product only goes
   on sale once a payout account is complete: when they type one and have not set payouts up, a line
   under the price says "Until your payouts are finished, this product is saved but not on sale yet. It goes on
   sale by itself once they are complete." with an underlined "Set up payouts" link. Typing 0 takes
   the line away, and a free product needs no payouts.
   Under the name, "Description (optional)" is a box for what shoppers should know about the product (plain text, up to 2,000 characters), and "Add a detail" adds a row of their own to it: a name and a value, such as "Material" and "oak" (up to 20 rows; "Remove" drops a row). Both can be left empty. A row with only a name or only a value is refused with "Detail row 1 needs a value." (or "needs a label."), and a description that is too long says how many characters it is and the limit.
3. Most people have no model of their product yet, so the window offers making one first: "Make a
   model from a video". Tap "Record" (it reads "Choose a video" on a computer with no camera) and
   film the product, walking one steady lap all the way around it, starting facing its front. After you
   choose "Generate model" four pictures appear, labelled Front, Left, Back and Right, each with a slider
   to pick a better moment in your video. If two pictures look alike, a line under them names which
   (a plain, one-colour product often does) and you can carry on if they really are different
   sides; "Make my model from these views" is what starts it, and "Choose another video" goes back. No video? Tap
   "Use pictures instead" under it and choose four or more photographs, one for each side of the product; your
   pictures stay in the order you added them, each with a menu under it ("This is the front", back, left or right, or
   "Not used" when you gave more than four). Choosing a side another picture already has swaps the two and says so, and
   "Make my model from these views" stays off, naming the side, until all four sides have a picture. "Choose other pictures" goes back. If you already have a model file,
   tap "Upload a model file I already have" under it, and choose the .glb or .fbx file with
   "Choose File" (up to 20MB). Tick "This is a digital good" only for things like an avatar or an
   art file that is delivered, not placed.
   A product that is sent by post also has a row that reads "Ships United States only" to start. Tapping it opens one tick per
   place (United States, Canada, Mexico, United Kingdom, European Union, Australia and New Zealand, Japan and
   South Korea, Everywhere else) under "Tick each place you ship to, and untick any you do not."; only the United States is ticked to start and at least one has to stay ticked
   ("Choose at least one place this ships to."). A digital good has no such row.
   Once shipping amounts are on, each ticked place also has two boxes, "Shipping cost, $" (it starts empty and has to be filled in: type 0 for free shipping) and "Each additional product, $ (optional)",
   and a ticked United States has a tick box "Different amounts by region" that opens the same two boxes for East, South, Midwest and West
   (a region left empty uses the United States amount). If those boxes are not there, there is no shipping amount to fill in. Either
   way a buyer never sees a separate shipping line: the price they see already includes it.
4. Tap "Generate model" for a video, or "Add product" for a file. The app shows a preview; this can
   take a moment, and a video takes a couple of minutes. A model made from a video needs only the video:
   the name, the price and the shipping can be left until the end, and if one is missing when they tap
   "Create product" the window shows those boxes again on that step and says which one to fill in.
5. The window is now called "Confirm dimensions". Set the product's real size with
   "Width (X)", "Depth (Y)" and "Height (Z)" in metres; changing one changes the
   other two so the proportions stay the same. If the model came out the wrong shape (too tall for
   its base, say), tick "Set each side separately": each side is then typed on its own and the model
   is stretched to fit. Unticking it brings the model's own shape back from the width.
   Under the sizes, "Photos shoppers will see" holds the four views taken from a video; "Remove" drops one,
   and "Add photos" adds your own pictures, up to eight in all. They are kept with the product.
   Further down, "An avatar or an animation?" is closed to start with. Tapping it shows the two tick boxes for listing the model as an
   equippable avatar or as an animation; for a model that carries its own motion it opens by itself. A plain product leaves it closed.
6. Tap "Create product".

**You will see:** the window closes and the product is on your showroom shelf (and in
your "My products" list).

**If something goes wrong:**
- The window says "Name is required.", "Enter a price — use 0 for a free product.",
  "Record a video first, or use pictures instead." or "Choose a .glb or .fbx file first." Fill in the one it names and
  tap the button again. The app checks the price on this first step, not later.
- The line "Until your payouts are finished, this product is saved but not on sale yet. It goes on sale by
  itself once they are complete." is under the price: they have no complete payout account yet.
  The product is saved with its price and shoppers cannot see or buy it until then. Tap "Set up
  payouts" (the steps are in "Where do I set up payouts and tax forms?") whenever they like; it goes
  on sale by itself when that is complete. Or make it free, which needs nothing.
- You are on the file way and have no model file: tap "Make a model from a video instead" under
  the file picker. It takes a short video of one object and uses one of your video credits, which
  the video part of the window shows. "Upload a model file I already have" goes back to the file.
- The model was made but the app says "The model was made, but it came out too large for us to keep. Your
  credit has been returned. We've been told, so please wait before trying again.": a second try would come
  back the same size, so do not tell them to retry now. Their credit is back; offer to pass it to the team.
- Turning a video into a model is not switched on: the window opens on the file way, has no
  "Make a model from a video" button, and says "Turning a video into a model is not switched on
  yet." Tell the person it is not available yet and that uploading a model file still works.
- You tapped "Generate model" and the window says "Turning a video into a model isn't available right now. Your free generation was not used, and your video is still here to try again.": the service that makes the model is down for the moment. Nothing was used up and the video is still chosen, so they can tap the button again later.
- The window shows an error after "Add product" that is not one of those: ask the
  person to read it out, and offer to pass it to the team.
- You already have a product with that name: the app asks you to confirm before it
  makes a second one.

```controls sell
#bud-petal-sell-add-product | Add a product
#add-product-upload-btn | Create or upload my own model
#upload-video-input | video
#upload-mode-file-btn | Upload a model file I already have
#upload-mode-video-btn | Make a model from a video instead
#upload-submit-btn | Add product
#upload-description | Description
#upload-add-detail-btn | Add a detail
```

### How do I sell a product someone else already made?

1. In Sell, tap the round logo at the top left (the bud), then the Sell petal, then "Add a product", then
   "Sell one that is already here".
2. Look through the products, or type in "Search products". Tap the one you want to
   sell.
3. Fill in "Your price" (0 for free). "Stock quantity (optional)" is how many you
   have; leave it blank for unlimited.
4. Tap "Add listing". Tap "Back" instead to choose a different product.

**You will see:** the product appears in your "My products" list with your own
price and stock. The original maker's listing is not changed.

**If something goes wrong:**
- "Stock must be a whole number from 0 to 1,000,000, or left blank." Type digits only, or
  clear the box.
- The price is refused: it must be a number, 0 or more.

```controls sell
#add-product-sell-too-btn | Sell one that is already here
#sell-this-too-search-input | Search products
#sell-this-too-add-btn | Add listing
#sell-this-too-back-btn | Back
```

### How do I find, change the price of, or rename one of my products?

1. In "My products", tap the product's name to open it. "Manage" is the view that
   shows each product with its buttons; "List view" is a plainer list.
2. To find one quickly, type in "Search products" above the list, or use the
   category and sort boxes beside it.
3. To rename it, tap "Rename", type the new name in the window that opens and
   confirm.
4. To change its price, tap "Edit price" on the product (it sits right under the price, or under
   "Not priced" for a product with no price yet), type the new price and tap "Save price". "Save price" (and "Save description") stays greyed until what is typed is different from what is saved; the same money typed another way ("0.5" and "$0.50") is not a change. The
   other "Edit" lines (size, shipping, returns) are under "Settings" and work the same way:
   open it, change it, tap its own Save button. "Edit shipping" is one tick box for each place the product is sent to (United States, Canada, Mexico, United Kingdom, European Union, Australia and New Zealand, Japan and South Korea, Everywhere else); at least one has to stay ticked ("Choose at least one place this ships to."), and "Save shipping" keeps the choice. With shipping amounts on, the same boxes as in the upload step ("Shipping cost, $", "Each additional product, $ (optional)", and "Different amounts by region" under the United States) sit by each ticked place and are kept by "Save shipping" too; a refused amount is told in the line under the choices, with the cursor put in the box to fix (for example "Enter the shipping cost as dollars, like 12.50, or leave it empty for none."). Buyers in a place that is not ticked see the product dimmed if they have turned on "Dim what cannot ship to me".
   To say more about it, tap "Edit description" on the product: "Description (optional)" holds what shoppers should
   know (plain text, up to 2,000 characters) and "Add a detail" adds a row of their own, a name and a value such as "Material" and "oak" (up to
   20 rows; "Remove" drops one). Tap "Save description"; clearing both and saving takes the description off.
5. To change how many are in stock, tap the product in your showroom. A small card opens
   beside it showing its price and its stock ("No limit on stock", "3 in stock" or "Sold out").
   Tap "Stock" on that card, type how many you have left (a whole number, 0 or more) and
   tap "Save". Leave the box blank for no limit; 0 marks it sold out.
6. While a shopper's bank payment for the product is on its way, what it pays for is held and the card says so, for
   example "2 in stock. 1 more is held for a bank payment on its way." or "None in stock. 1 is held for a bank payment on
   its way." The line under the stock box then adds that the held ones are "not counted in this number" and come "back if
   the payment does not arrive." The order appears in "Orders" when the money arrives.

**You will see:** the new name or price on the product straight away, and the word
"Saved." beside the button. A priced product with no payout account set up also carries "Not on sale yet." and a "Set up payouts" link under its name.

**If something goes wrong:**
- "You already have another product named ... Rename anyway?" You can keep the
  name or choose another.
- A price above the limit is refused with a message naming the limit.
- "Stock must be a whole number from 0 to 1,000,000, or left blank for no limit." Type digits
  only, or clear the box.
- The stock is lower than they expect and nothing new is in "Orders": look for "held for a bank payment on its way" on
  the product's card (step 6). They should not raise the number to make up for it: the held ones go to that shopper if
  the payment arrives, and come back by themselves if it does not.
- A line under the price box begins "You receive": it says what one sale at that price brings them. Read out what it
  says and do not work a figure out yourself; anything more about amounts is for the runbook's hand-off.
- Where Sell shows two price boxes, "Price in the world (by card)" and "Price by bank", they are one price told two ways:
  typing in either fills the other, and the "You receive" line under them says what one sale brings, which is the same
  however the shopper pays. There, "A price in the world is free or at least $0.32. For a smaller price, type the bank
  price instead." means what it says: they type the small amount in "Price by bank". Where Sell shows one price box,
  that is the price in the world, and there is no second box to look for.
- Something changed does not show up: close "My products" and open it again with
  the round logo at the top left, the Sell petal, then "My products"; if it is still wrong, ask
  what they see and offer to pass it on.

```controls sell
.seller-view-btn[data-view="manage"] | Manage
.seller-view-btn[data-view="list"] | List view
#seller-search-input | Search products
```

```controls sell-row
.seller-rename-btn | Rename
.seller-price-toggle | Edit price
.seller-price-save-btn | Save Price
.seller-describe-toggle | Edit description
.seller-describe-save-btn | Save description
```

### How do I take a product off sale, and what do buyers keep?

1. In "My products", in the "Manage" view, tap the product to open it, then tap
   "Delete".
2. A window called "Delete this product?" names it and says it cannot be undone.
   Tap "Delete" in that window to go ahead, or the cancel button to keep it.

**You will see:** the product leaves your list and the showroom.

**What buyers keep:** a digital good such as an avatar or an animation that
someone has already bought is taken off sale but stays with the people who own it,
exactly as it was; it keeps working for them and they are not told. A product that
nobody owns and nothing uses is removed completely.

**If something goes wrong:**
- The window says "Still placed somewhere — remove those instances first, or
  Duplicate to edit a copy instead." Someone has it placed on a lándlet. It cannot
  be deleted while that is so.
- It says the product is still saved in someone's layout library, or was used in a
  lándlet's past published version. It cannot be deleted while that is so; do not
  promise when it will be possible, and offer to pass it to the team.
- They only want a quiet copy to change: "Duplicate" (under "Settings" on the
  product) makes a copy to edit without touching the original.

```controls sell
.seller-view-btn[data-view="manage"] | Manage
```

```controls sell-row
.seller-row-action-btn.danger | Delete
```

### Where do I set up payouts and tax forms?

1. Switch to Sell (tap the round logo at the top left, then the "Sell" petal), then tap the logo again and the "Sell" petal to open Sell's menu.
2. Tap "Payouts". The leaf that opens says first what is owed to them so far (even when it is $0.00), then whether a payout account is set up.
3. "Set up payouts" opens a short form that starts with "Who is being paid?" with two choices side by side: themselves (already chosen) or "A business". Paying themselves gets two steps: "About you", then "Where you live" and "Your bank". A business gets a step of its own first, "Your business" (legal name, business structure, EIN, business phone number and address), then "About you, as the business's representative" (their name, date of birth, last 4 digits of their SSN, phone number, their role in the business and, for a structure with more than one owner, the share of the business they own, which they may leave blank), then "Where you live" and "The business's bank", an account in the business's name. Someone who is a sole proprietor with no EIN pays themselves, the first choice. Use "Next" and "Back" to move between steps; the last step's button is "Set up payout account". If an account already exists, "Change payout details" (or "Continue setup", when the payment provider needs something more) opens the same steps.
4. Once a payout account exists, the leaf says how they are paid, in one of two ways; say whichever they see.
   Where the leaf has a "Cash out" button: it appears whenever something is available. Under the amount owed the leaf says "Available to cash out", and "Held" and "Next eligible" when some sales are still clearing. Tapping "Cash out" says "Payout requested." beside the balance. The button is not there while nothing is available.
   Where the leaf has a line that begins "Your balance is paid out once a month, free, when it reaches": there is no "Cash out". The amount at the top is what their balance holds (with "Ready to be paid out" and "Still clearing" under it when part of it is still clearing). The balance is paid to their bank once a month at no charge once it reaches the amount that line names. To be paid sooner they tap the button that begins "Take" and ends "now": the leaf first says what the payment provider charges to send it and how much is sent, a box asks them to confirm those figures, and then it says "Payout requested." One such payout can be taken in a month. If there would be too little left after the charge, the leaf says so in place of the button.
   To be paid into a different bank account, they tap "Change bank account" in the same leaf: two fields, "Routing number" (nine digits) and "Account number", and "Save bank account". It says "Only the bank account changes. Your other details stay as they are." and, once saved, "Your bank account was changed." Everything else about the account is changed with "Change payout details", which opens the whole form again. A builder finds the same "Change bank account" under "Redeem higgles" in Settings, on the "Build" tab.
   When the payment provider still needs a business's legal name or EIN (most often because the EIN did not match IRS records for the name as it was typed), the leaf says so in plain words and shows "Correct business name or EIN": two fields, "Legal name" and "EIN (tax number)", and "Save name and EIN". It says "Only the business name and EIN change. Type the name exactly as it reads on the IRS letter that gave the EIN." A new business can take a few weeks to appear in the IRS records that are checked. The leaf also keeps a button that continues on the payment provider's own page, where the IRS letter can be sent instead.
5. Tax paperwork is not in Sell. It is in Settings, on the "General" tab, in the closed row "Account and tax": "Tax paperwork" shows its status (it says "Not needed yet" until combined earnings make it required), and "Show the tax form" opens the form (it opens by itself once earnings have crossed the reporting threshold and none is on file, and the status then says "Needed now"). They pick "W-9 (US person)" or "W-8BEN (non-US person)", fill every field (a blank one is refused by its name), and tap "Submit tax paperwork" (or "Update tax paperwork" once one is on file), which says "Submitted." beside the button. An identity check, where one is asked for, is filled in on the screen that asks for it.

6. Why it matters: charging for a product needs a complete payout account, and giving a product away does not. Until payouts are set up they can add any product, free or priced. A free product is on sale at once (anyone verified can take it). A priced product is saved but "not on sale yet": shoppers and other builders cannot see or buy it, and it goes on sale by itself the moment the payout account is complete, with one notice saying so ("Your payouts are set up. 3 products are now on sale."). In "My products" each such product says "Not on sale yet." with a "Set up payouts" link, and one line at the top counts them ("3 products are waiting for payouts."). If a payout account later stops being complete, the same products go off sale again and the notice that more information is needed before payouts can continue says so.

**You will see:** at the top of the "Payouts" leaf, how much is owed to them so far, then the payout account's status.

**If something goes wrong:**
- Anything about an amount, whether they are eligible, a payout that is late or
  wrong, a tax figure or a refund is not for the assistant to answer: say so
  plainly and use the runbook's hand-off.
- The fields look different from what is described here: ask what they see, and
  offer to pass it to the team.

```controls sell
.mode-nav-btn[data-mode="sell"] | Sell
#bud-petal-sell-payouts | Payouts
```

### What am I not allowed to sell?

1. The Terms have a section called "Products that may not be sold". It lists five kinds of product: weapons capable of serious harm, controlled substances and drug paraphernalia, adult content, counterfeit goods and trademarked goods sold without permission, and live animals.
2. When they add a product (tap the round logo at the top left, then the "Sell" petal, then "Add a product"), a short line under "Name" says "Some products may not be sold." and links to that section, once the Terms are open to the public. The link opens in a new tab, so what they have typed stays where it is.
3. Anyone can report a product that breaks the list, and one that does can be removed.

**You will see:** the line "Some products may not be sold. See what is not allowed" under "Name" in "Add a product".

**If something goes wrong:**
- The line is not there: the Terms are not public yet, so say what the list says and offer to pass it to the team.
- They ask whether one specific product is allowed: say plainly that you cannot rule on it and use the runbook's hand-off.

```controls sell
.mode-nav-btn[data-mode="sell"] | Sell
#bud-petal-sell-add-product | Add a product
```

### Where do I see what I have sold, and mark something shipped?

1. Switch to Sell (tap the round logo at the top left, then the "Sell" petal), then tap the logo again and the "Sell" petal to open Sell's menu.
2. Tap "Orders". Every sale of every product they have for sale is one row, newest first: the product's name, who bought it, how many, the total, what they earned and when. A physical product's row also says "Ship to" with the name and address the buyer gave for that order (plain text, so it can be copied onto a label). An order that has been refunded shows no address.
3. For a real-money sale of a physical product, "Mark shipped" starts the clock that releases the money to the seller. It has two optional boxes, "Carrier (optional)" and "Tracking number (optional)", which the buyer then sees under the order in "My purchases". After it, the row says "Shipped" with the date, and that the money is released to the seller 7 days after shipping if the buyer has not confirmed delivery sooner; once they have, it says "Delivery confirmed — this money is released to you." A shipped row shows the carrier and tracking number, or "No carrier or tracking number given.", with "Add tracking" or "Edit tracking" to give or correct them ("Save tracking" keeps them).
4. "Refund" on a row asks "Refund this order?" first, names the buyer and the amount, and says it cannot be undone. When two products from the same seller were bought together and one is refunded, the amount is that product's price plus the part of the shipping the other product no longer needs, at 99%: the buyer ends up having paid what the product they kept would have cost on its own, whichever of the two is refunded, and the two refunds add up to everything that was charged. The row says so in the same line. A sale that has been refunded says "Refunded". A product with returns turned off says "Returns are turned off for this product" instead of the button, and a sale already paid out says "Paid out — contact support for a refund".
5. An order the buyer's bank has questioned says "Disputed:" with the reason in plain words, and "Evidence is due" with a date. They are told once when it opens, in a notice that opens Orders. If the order has no tracking number yet, the row says to add the carrier and tracking number; that is the one thing a seller can do. When the bank decides in their favour the row says "Won: the money counts toward your earnings again."

6. An order a shopper paid for by bank says "(paid by bank)" after its total. What the seller keeps is the same as for a card. A bank order only appears once the money has arrived, which is up to four business days after the shopper paid. If the buyer's bank later takes that payment back, the row says "The buyer's bank returned this payment, so the sale is cancelled. A returned bank payment is final, so there is no evidence to send." and "Cancelled: the buyer's bank returned the payment", and the seller is told once in a notice that opens Orders.

**You will see:** "No orders yet. When someone buys one of your products, it will show up here." until something sells.

**If something goes wrong:**
- A refund, a missing payment or an amount that looks wrong is not for the assistant to answer: say so plainly and use the runbook's hand-off.
- A bank payment that was returned is a money question too: explain what the row says, do not say whether or when anything will be made good, and use the runbook's hand-off.
- A dispute is a money question: explain what the row says, do not promise how it will end or that evidence will be sent for them, and use the runbook's hand-off.
- The list looks different from what is described here: ask what they see, and offer to pass it to the team.

```controls sell
.mode-nav-btn[data-mode="sell"] | Sell
#bud-petal-sell-orders | Orders
```


### How do a buyer and a seller message each other about an order?

1. A seller switches to Sell, opens its menu and taps "Orders", then taps "Message the buyer" on the order's row. A buyer opens "My purchases" (in Shop's menu) and taps "Message the seller" on the order's row. The button is only on an order that moved money: a free product has none.
2. The messages open as the next leaf, headed with the product's name and who it is with. What was said reads oldest first, theirs on the left and the person's own on the right. It is plain text that can be selected; links are not made clickable and pictures cannot be sent. A message can be up to 1,000 characters.
3. Type in the box and tap "Send". If a limit was reached the app says how many are allowed and when to try again. If the order's messages have closed (60 days after the order ends) the box is gone and the leaf says the date, but what was said stays there to read. If the other person has left higglehaven nothing more can be sent. When either side has blocked the other, the only thing said is "You can't message this person."
4. A new message raises one notice for the other person, "A message about your order of" the product, and no more while that one is unread. Tapping it opens the thread, and opening the thread clears the notice. The words of a message are never in the notice.
5. "Back to orders" or "Back to my purchases" at the bottom of the leaf returns to the list.

**You will see:** "No messages yet" with a line for the person's own side until someone writes.

**If something goes wrong:**
- A refund, a missing payment or an amount that looks wrong is not for the assistant to answer: say so plainly and use the runbook's hand-off.
- The person says they were threatened, harassed or asked for something wrong in a thread: do not ask them to repeat the words, and use the runbook's hand-off.
- There is no "Message the seller" or "Message the buyer" button on an order: it moved no money, so there is nothing to message about. Say so.
- The leaf looks different from what is described here: ask what they see, and offer to pass it to the team.

```controls sell
.mode-nav-btn[data-mode="sell"] | Sell
#bud-petal-sell-orders | Orders
```

### How do I rename my shop, or start my seller profile over?

1. Switch to Sell, tap the logo and then the "Sell" petal to open Sell's menu, and tap "Storefront".
2. The leaf shows the shop name. "Rename" changes it. "Reset profile" starts the seller profile over after a confirmation, and says what it will do first.

**You will see:** the new name in the leaf straight away.

**If something goes wrong:**
- "Reset profile" is refused: the leaf shows the reason; do not promise anything about money, and use the runbook's hand-off if it is about unpaid proceeds.

```controls sell
.mode-nav-btn[data-mode="sell"] | Sell
#bud-petal-sell-storefront | Storefront
```
