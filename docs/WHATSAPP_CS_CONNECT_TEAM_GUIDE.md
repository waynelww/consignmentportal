# Connect the CS WhatsApp number to XCMS — team guide

Goal: link the customer-service WhatsApp number **+60 11-5425 7317** to the WhatsApp Cloud API in **coexistence mode**, so the WhatsApp Business app on the CS phone keeps working (no chats lost) and XCMS can send store blasts from the same number.

Everything on Meta's side is prepared (app approved, Tech Provider registered, signup config live). What is left is a ~5 minute click-through in a Meta popup plus one QR scan on the CS phone. The person doing it just has to click; nothing needs typing except the phone number.

## Who can do it

The person needs ALL of these:

1. A Facebook account that is an **admin (full control) of the Xocks business portfolio** (Business ID 851885455824098). Wayne can add someone in Meta Business Suite → Settings → People → Add people → Full control.
2. An **XCMS admin login** at https://consignmentportal.vercel.app (any admin role works).
3. The **CS phone** in hand, with the WhatsApp Business app updated to the latest version from the App Store / Play Store, with internet on.

Use a laptop/desktop with Chrome. Log in to Facebook in that browser first with the admin account.

## Steps

1. Open https://consignmentportal.vercel.app/admin/whatsapp/onboard and log in to XCMS.
2. Click **Connect WhatsApp number**. A Meta popup opens titled "Facebook Login for Business".
3. Screen "Seamlessly connect your account to Xocks" → click **Continue**.
4. If it asks which Facebook profile to continue as → pick the admin account.
5. **Business portfolio** → choose **Xocks**. Do NOT create a new business.
6. **WhatsApp Business Account** → choose the **existing** Xocks account (ID ends in **…6008**, it holds the approved message templates). Do NOT click "Create new WhatsApp Business Account".
7. **Phone number** → it asks whether the number is already used on WhatsApp.
   - Choose the option that says the number is **already in use on the WhatsApp Business app** / "Connect your existing WhatsApp Business app number" (this is coexistence).
   - Do NOT choose SMS or voice-call verification. That path disconnects the app and the chats.
   - If it asks for the number, enter **+60 11 5425 7317** (country Malaysia +60).
   - If Meta says the number already exists / is pending in the account, stop and tell Wayne. There is an old pending entry that may need removing first.
8. **QR code** → a QR code appears in the popup. On the CS phone open WhatsApp Business → Settings → **Linked devices** → **Link a device**, and scan it. (Some versions show the prompt as a message inside the app instead.)
9. Wait. The popup should show a success/"Finish" screen, then close on its own. The XCMS page behind it shows the connection as done.
10. Do NOT close the popup early. If it closes by itself before any success screen, open the onboard page again and restart from step 2.

## When done, send Wayne

- A screenshot of the final success screen (or of any error).
- Confirm the WhatsApp Business app on the CS phone still opens and still shows its chats.

Wayne/Claude will then wire the new phone number ID into XCMS (Vercel env vars, webhook subscription) and run a test send. The team does not need to touch Vercel or Meta Developers.

## If something looks different

- Popup says "Xocks can't onboard customers right now" → tell Wayne; this is a Meta-side registration issue, not something the team can fix.
- It only offers SMS/voice verification and no "already using WhatsApp Business app" choice → stop, do not verify, tell Wayne. Usually means the CS phone's app is outdated or the number is on the regular WhatsApp app, not WhatsApp Business.
- "You don't have permission" / business not listed → the Facebook account is not an admin of the Xocks portfolio (see "Who can do it").

Reference: docs/WHATSAPP_SETUP.md §10 has the technical details.
