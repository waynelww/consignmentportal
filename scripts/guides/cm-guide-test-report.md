# Central Market till guide: test results

Run 2026-12-16T07:45:26.027Z against http://localhost:3101. Viewports: 390px, 360px.
Result: 474 PASS, 0 FAIL.

| # | Area | Check | Viewport | Result | Detail |
|---|---|---|---|---|---|
| 1 | 1 Sign-in screen | no horizontal overflow | 390px | PASS | overflow 0px |
| 2 | 1 Sign-in screen | guide buttons at least 40 px | 390px | PASS | ok |
| 3 | 1 Sign-in screen | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 4 | Till buttons (existing till UI, not changed) | 1 Sign-in screen: buttons at least 40 px | 390px | PASS | ok |
| 5 | 1 Sign-in screen | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 6 | 1 Sign-in screen | Help opens topic 1 for this screen | 390px | PASS | got "Log masuk dengan PIN anda" |
| 7 | 1 Sign-in screen | topic 1 lists its 4 steps | 390px | PASS | 4 listed |
| 8 | 1 Sign-in screen | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 9 | 1 Sign-in screen | help closes with its own Close button | 390px | PASS |  |
| 10 | 1 Sign-in screen | Help in English opens topic 1 | 390px | PASS | got "Sign in with your PIN" |
| 11 | 1 Sign-in screen | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 12 | 1 Sign-in screen | EN switch changes the guide text | 390px | PASS |  |
| 13 | 1 Sign-in screen | BM switch changes the guide text back | 390px | PASS |  |
| 14 | 1 Sign-in screen | language choice is remembered after reload | 390px | PASS |  |
| 15 | 1 Topics | topic list (BM) shows all 13 topics and no test-mode topic | 390px | PASS | 13/13 listed; test-mode topic shown: false |
| 16 | 1 Topics | topic list (EN) shows all 13 topics and no test-mode topic | 390px | PASS | 13/13 listed; test-mode topic shown: false |
| 17 | 1 Topics | open topic 1 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 18 | 1 Topics | open topic 2 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 19 | 1 Topics | open topic 3 (15 steps, pictures load) | 390px | PASS | 15 steps, 15/15 pictures |
| 20 | 1 Topics | open topic 4 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 21 | 1 Topics | open topic 5 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 22 | 1 Topics | open topic 6 (7 steps, pictures load) | 390px | PASS | 7 steps, 7/7 pictures |
| 23 | 1 Topics | open topic 7 (6 steps, pictures load) | 390px | PASS | 6 steps, 6/6 pictures |
| 24 | 1 Topics | open topic 8 (6 steps, pictures load) | 390px | PASS | 6 steps, 6/6 pictures |
| 25 | 1 Topics | open topic 9 (9 steps, pictures load) | 390px | PASS | 9 steps, 9/9 pictures |
| 26 | 1 Topics | open topic 10 (7 steps, pictures load) | 390px | PASS | 7 steps, 7/7 pictures |
| 27 | 1 Topics | open topic 11 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 28 | 1 Topics | open topic 12 (8 steps, pictures load) | 390px | PASS | 8 steps, 8/8 pictures |
| 29 | 1 Topics | open topic 13 (8 steps, pictures load) | 390px | PASS | 8 steps, 8/8 pictures |
| 30 | 1 Walkthrough | walkthrough card 1 shows "Log masuk" | 390px | PASS | got "Log masuk" |
| 31 | 1 Walkthrough | walkthrough card 2 shows "Mula shift" | 390px | PASS | got "Mula shift" |
| 32 | 1 Walkthrough | walkthrough card 3 shows "Jual" | 390px | PASS | got "Jual" |
| 33 | 1 Walkthrough | walkthrough card 4 shows "Serah shift" | 390px | PASS | got "Serah shift" |
| 34 | 1 Walkthrough | walkthrough card 5 shows "Tamat hari" | 390px | PASS | got "Tamat hari" |
| 35 | 1 Walkthrough | walkthrough: Next to the end, then Done closes it | 390px | PASS |  |
| 36 | 1 Walkthrough | walkthrough reopens from Help and Skip closes it | 390px | PASS |  |
| 37 | 1 First sign-in | walkthrough opens by itself on the first sign-in | 390px | PASS | got "Log masuk" |
| 38 | 1 First sign-in | Skip mid-way closes the walkthrough | 390px | PASS |  |
| 39 | 1 First sign-in | walkthrough does not come back after it was seen | 390px | PASS |  |
| 40 | 1 Console and network | no console errors, failed requests or HTTP errors on the sign-in flow | 390px | PASS | none |
| 41 | 2 Home (owner) | no horizontal overflow | 390px | PASS | overflow 0px |
| 42 | 2 Home (owner) | guide buttons at least 40 px | 390px | PASS | ok |
| 43 | 2 Home (owner) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 44 | Till buttons (existing till UI, not changed) | 2 Home (owner): buttons at least 40 px | 390px | PASS | ok |
| 45 | 2 Home (owner) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 46 | 2 Home (owner) | Help opens the topic list on Home | 390px | PASS |  |
| 47 | 2 Home (owner) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 48 | 2 Home (owner) | help closes with its own Close button | 390px | PASS |  |
| 49 | 2 Home (owner) | Help in English shows the topic list | 390px | PASS | Help |
| 50 | 2 Home (owner) | EN switch changes the guide text | 390px | PASS |  |
| 51 | 2 Home (owner) | BM switch changes the guide text back | 390px | PASS |  |
| 52 | 2 Home (owner) | language choice is remembered after reload | 390px | PASS |  |
| 53 | 3 Sell | no horizontal overflow | 390px | PASS | overflow 0px |
| 54 | 3 Sell | guide buttons at least 40 px | 390px | PASS | ok |
| 55 | 3 Sell | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 56 | Till buttons (existing till UI, not changed) | 3 Sell: buttons at least 40 px | 390px | PASS | ok |
| 57 | 3 Sell | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 12 |
| 58 | 3 Sell | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 59 | 3 Sell | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 60 | 3 Sell | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 61 | 3 Sell | help closes with its own Close button | 390px | PASS |  |
| 62 | 3 Sell | Help in English opens topic 3 | 390px | PASS | got "Sell" |
| 63 | 3 Sell | Help in English lists its 15 steps | 390px | PASS | 15 listed |
| 64 | 3 Cart | no horizontal overflow | 390px | PASS | overflow 0px |
| 65 | 3 Cart | guide buttons at least 40 px | 390px | PASS | ok |
| 66 | 3 Cart | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 67 | Till buttons (existing till UI, not changed) | 3 Cart: buttons at least 40 px | 390px | PASS | ok |
| 68 | 3 Cart | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 69 | 3 Cart | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 70 | 3 Cart | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 71 | 3 Cart | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 72 | 3 Cart | help closes with its own Close button | 390px | PASS |  |
| 73 | 3 Cart | Help in English opens topic 3 | 390px | PASS | got "Sell" |
| 74 | 3 Cart | Help in English lists its 15 steps | 390px | PASS | 15 listed |
| 75 | 3 Payment | payment sheet opens | 390px | PASS |  |
| 76 | 3 Payment | complete a cash sale (mock accepts) | 390px | PASS |  |
| 77 | 5 Refill | no horizontal overflow | 390px | PASS | overflow 0px |
| 78 | 5 Refill | guide buttons at least 40 px | 390px | PASS | ok |
| 79 | 5 Refill | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 80 | Till buttons (existing till UI, not changed) | 5 Refill: buttons at least 40 px | 390px | PASS | ok |
| 81 | 5 Refill | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 82 | 5 Refill | Help opens topic 5 for this screen | 390px | PASS | got "Isi semula display" |
| 83 | 5 Refill | topic 5 lists its 4 steps | 390px | PASS | 4 listed |
| 84 | 5 Refill | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 85 | 5 Refill | help closes with its own Close button | 390px | PASS |  |
| 86 | 5 Refill | Help in English opens topic 5 | 390px | PASS | got "Refill the display" |
| 87 | 5 Refill | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 88 | 4 Void | no horizontal overflow | 390px | PASS | overflow 0px |
| 89 | 4 Void | guide buttons at least 40 px | 390px | PASS | ok |
| 90 | 4 Void | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 91 | Till buttons (existing till UI, not changed) | 4 Void: buttons at least 40 px | 390px | PASS | ok |
| 92 | 4 Void | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 93 | 4 Void | Help opens topic 4 for this screen | 390px | PASS | got "Batalkan jualan (Void)" |
| 94 | 4 Void | topic 4 lists its 4 steps | 390px | PASS | 4 listed |
| 95 | 4 Void | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 96 | 4 Void | help closes with its own Close button | 390px | PASS |  |
| 97 | 4 Void | Help in English opens topic 4 | 390px | PASS | got "Void a sale" |
| 98 | 4 Void | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 99 | 6 Damaged sock | no horizontal overflow | 390px | PASS | overflow 0px |
| 100 | 6 Damaged sock | guide buttons at least 40 px | 390px | PASS | ok |
| 101 | 6 Damaged sock | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 102 | Till buttons (existing till UI, not changed) | 6 Damaged sock: buttons at least 40 px | 390px | PASS | ok |
| 103 | 6 Damaged sock | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 104 | 6 Damaged sock | Help opens topic 6 for this screen | 390px | PASS | got "Sock rosak" |
| 105 | 6 Damaged sock | topic 6 lists its 7 steps | 390px | PASS | 7 listed |
| 106 | 6 Damaged sock | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 107 | 6 Damaged sock | help closes with its own Close button | 390px | PASS |  |
| 108 | 6 Damaged sock | Help in English opens topic 6 | 390px | PASS | got "Damaged sock" |
| 109 | 6 Damaged sock | Help in English lists its 7 steps | 390px | PASS | 7 listed |
| 110 | 7 Online exchange | no horizontal overflow | 390px | PASS | overflow 0px |
| 111 | 7 Online exchange | guide buttons at least 40 px | 390px | PASS | ok |
| 112 | 7 Online exchange | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 113 | Till buttons (existing till UI, not changed) | 7 Online exchange: buttons at least 40 px | 390px | PASS | ok |
| 114 | 7 Online exchange | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 115 | 7 Online exchange | Help opens topic 7 for this screen | 390px | PASS | got "Pertukaran online" |
| 116 | 7 Online exchange | topic 7 lists its 6 steps | 390px | PASS | 6 listed |
| 117 | 7 Online exchange | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 118 | 7 Online exchange | help closes with its own Close button | 390px | PASS |  |
| 119 | 7 Online exchange | Help in English opens topic 7 | 390px | PASS | got "Online exchange" |
| 120 | 7 Online exchange | Help in English lists its 6 steps | 390px | PASS | 6 listed |
| 121 | 8 Sync list | Sync list sheet opens | 390px | PASS |  |
| 122 | 9 Hand over (outgoing) opens 9A | no horizontal overflow | 390px | PASS | overflow 0px |
| 123 | 9 Hand over (outgoing) opens 9A | guide buttons at least 40 px | 390px | PASS | ok |
| 124 | 9 Hand over (outgoing) opens 9A | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 125 | Till buttons (existing till UI, not changed) | 9 Hand over (outgoing) opens 9A: buttons at least 40 px | 390px | PASS | ok |
| 126 | 9 Hand over (outgoing) opens 9A | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 127 | 9 Hand over (outgoing) opens 9A | Help opens topic 9 for this screen | 390px | PASS | got "Serah shift (anda keluar)" |
| 128 | 9 Hand over (outgoing) opens 9A | topic 9 lists its 9 steps | 390px | PASS | 9 listed |
| 129 | 9 Hand over (outgoing) opens 9A | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 130 | 9 Hand over (outgoing) opens 9A | help closes with its own Close button | 390px | PASS |  |
| 131 | 9 Hand over (outgoing) opens 9A | Help in English opens topic 9 | 390px | PASS | got "Hand over (you are leaving)" |
| 132 | 9 Hand over (outgoing) opens 9A | Help in English lists its 9 steps | 390px | PASS | 9 listed |
| 133 | 9 Hand over pictures | topic 9 shows its 9 steps and pictures | 390px | PASS | 9 steps, 9 pictures loaded |
| 134 | 9 Handover (outgoing) | every DISPLAY box starts empty (4 boxes) | 390px | PASS | all blank |
| 135 | 9 Handover (outgoing) | each DISPLAY box shows a grey "target" hint | 390px | PASS | target 6 / target 6 / target 6 |
| 136 | 9 Handover (outgoing) | submit stays disabled while boxes are blank | 390px | PASS |  |
| 137 | 12 End of day | no horizontal overflow | 390px | PASS | overflow 0px |
| 138 | 12 End of day | guide buttons at least 40 px | 390px | PASS | ok |
| 139 | 12 End of day | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 140 | Till buttons (existing till UI, not changed) | 12 End of day: buttons at least 40 px | 390px | PASS | ok |
| 141 | 12 End of day | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 142 | 12 End of day | Help opens topic 12 for this screen | 390px | PASS | got "Tamat hari" |
| 143 | 12 End of day | topic 12 lists its 8 steps | 390px | PASS | 8 listed |
| 144 | 12 End of day | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 145 | 12 End of day | help closes with its own Close button | 390px | PASS |  |
| 146 | 12 End of day | Help in English opens topic 12 | 390px | PASS | got "End of day" |
| 147 | 12 End of day | Help in English lists its 8 steps | 390px | PASS | 8 listed |
| 148 | 11 End of day | every DISPLAY box starts empty (4 boxes) | 390px | PASS | all blank |
| 149 | 11 End of day | each DISPLAY box shows a grey "target" hint | 390px | PASS | target 6 / target 6 / target 6 |
| 150 | 11 End of day | submit stays disabled while boxes are blank | 390px | PASS |  |
| 151 | 12 Shift result (after end of day) | no horizontal overflow | 390px | PASS | overflow 0px |
| 152 | 12 Shift result (after end of day) | guide buttons at least 40 px | 390px | PASS | ok |
| 153 | 12 Shift result (after end of day) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 154 | Till buttons (existing till UI, not changed) | 12 Shift result (after end of day): buttons at least 40 px | 390px | PASS | ok |
| 155 | 12 Shift result (after end of day) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 156 | 12 Shift result (after end of day) | Help opens topic 12 for this screen | 390px | PASS | got "Tamat hari" |
| 157 | 12 Shift result (after end of day) | topic 12 lists its 8 steps | 390px | PASS | 8 listed |
| 158 | 12 Shift result (after end of day) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 159 | 12 Shift result (after end of day) | help closes with its own Close button | 390px | PASS |  |
| 160 | 12 Shift result (after end of day) | Help in English opens topic 12 | 390px | PASS | got "End of day" |
| 161 | 12 Shift result (after end of day) | Help in English lists its 8 steps | 390px | PASS | 8 listed |
| 162 | 1 Console and network | no console errors, failed requests or HTTP errors on the till | 390px | PASS | none |
| 163 | 2 Start shift (no shift open) | no horizontal overflow | 390px | PASS | overflow 0px |
| 164 | 2 Start shift (no shift open) | guide buttons at least 40 px | 390px | PASS | ok |
| 165 | 2 Start shift (no shift open) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 166 | Till buttons (existing till UI, not changed) | 2 Start shift (no shift open): buttons at least 40 px | 390px | PASS | ok |
| 167 | 2 Start shift (no shift open) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 168 | 2 Start shift (no shift open) | Help opens the topic list on Home | 390px | PASS |  |
| 169 | 2 Start shift (no shift open) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 170 | 2 Start shift (no shift open) | help closes with its own Close button | 390px | PASS |  |
| 171 | 2 Start shift (no shift open) | Help in English shows the topic list | 390px | PASS | Help |
| 172 | 2 Start shift screen | no horizontal overflow | 390px | PASS | overflow 0px |
| 173 | 2 Start shift screen | guide buttons at least 40 px | 390px | PASS | ok |
| 174 | 2 Start shift screen | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 175 | Till buttons (existing till UI, not changed) | 2 Start shift screen: buttons at least 40 px | 390px | PASS | ok |
| 176 | 2 Start shift screen | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 177 | 2 Start shift screen | Help opens topic 2 for this screen | 390px | PASS | got "Mula shift anda" |
| 178 | 2 Start shift screen | topic 2 lists its 4 steps | 390px | PASS | 4 listed |
| 179 | 2 Start shift screen | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 180 | 2 Start shift screen | help closes with its own Close button | 390px | PASS |  |
| 181 | 2 Start shift screen | Help in English opens topic 2 | 390px | PASS | got "Start your shift" |
| 182 | 2 Start shift screen | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 183 | 11 This is <name>'s shift | no horizontal overflow | 390px | PASS | overflow 0px |
| 184 | 11 This is <name>'s shift | guide buttons at least 40 px | 390px | PASS | ok |
| 185 | 11 This is <name>'s shift | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 186 | Till buttons (existing till UI, not changed) | 11 This is <name>'s shift: buttons at least 40 px | 390px | PASS | ok |
| 187 | 11 This is <name>'s shift | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 188 | 11 This is <name>'s shift | Help opens topic 11 for this screen | 390px | PASS | got ""Ini shift <nama>"" |
| 189 | 11 This is <name>'s shift | topic 11 lists its 4 steps | 390px | PASS | 4 listed |
| 190 | 11 This is <name>'s shift | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 191 | 11 This is <name>'s shift | help closes with its own Close button | 390px | PASS |  |
| 192 | 11 This is <name>'s shift | Help in English opens topic 11 | 390px | PASS | got ""This is <name>'s shift"" |
| 193 | 11 This is <name>'s shift | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 194 | Test mode (team only) | orange TEST MODE banner shows, as before | 390px | PASS |  |
| 195 | Test mode (team only): Home | no horizontal overflow | 390px | PASS | overflow 0px |
| 196 | Test mode (team only): Home | guide buttons at least 40 px | 390px | PASS | ok |
| 197 | Test mode (team only): Home | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 198 | Till buttons (existing till UI, not changed) | Test mode (team only): Home: buttons at least 40 px | 390px | PASS | ok |
| 199 | Test mode (team only): Home | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 58 |
| 200 | Test mode (team only): Home | Help opens the topic list on Home | 390px | PASS |  |
| 201 | Test mode (team only): Home | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 202 | Test mode (team only): Home | help closes with its own Close button | 390px | PASS |  |
| 203 | Test mode (team only): Home | Help in English shows the topic list | 390px | PASS | Help |
| 204 | Test mode (team only): Sell | no horizontal overflow | 390px | PASS | overflow 0px |
| 205 | Test mode (team only): Sell | guide buttons at least 40 px | 390px | PASS | ok |
| 206 | Test mode (team only): Sell | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 207 | Till buttons (existing till UI, not changed) | Test mode (team only): Sell: buttons at least 40 px | 390px | PASS | ok |
| 208 | Test mode (team only): Sell | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 60 |
| 209 | Test mode (team only): Sell | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 210 | Test mode (team only): Sell | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 211 | Test mode (team only): Sell | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 212 | Test mode (team only): Sell | help closes with its own Close button | 390px | PASS |  |
| 213 | Test mode (team only): Sell | Help in English opens topic 3 | 390px | PASS | got "Sell" |
| 214 | Test mode (team only): Sell | Help in English lists its 15 steps | 390px | PASS | 15 listed |
| 215 | 10 Take over (incoming, before sign-in) | no horizontal overflow | 390px | PASS | overflow 0px |
| 216 | 10 Take over (incoming, before sign-in) | guide buttons at least 40 px | 390px | PASS | ok |
| 217 | 10 Take over (incoming, before sign-in) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 218 | Till buttons (existing till UI, not changed) | 10 Take over (incoming, before sign-in): buttons at least 40 px | 390px | PASS | ok |
| 219 | 10 Take over (incoming, before sign-in) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 220 | 10 Take over (incoming, before sign-in) | Help opens topic 10 for this screen | 390px | PASS | got "Ambil alih shift (anda masuk)" |
| 221 | 10 Take over (incoming, before sign-in) | topic 10 lists its 7 steps | 390px | PASS | 7 listed |
| 222 | 10 Take over (incoming, before sign-in) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 223 | 10 Take over (incoming, before sign-in) | help closes with its own Close button | 390px | PASS |  |
| 224 | 10 Take over (incoming, before sign-in) | Help in English opens topic 10 | 390px | PASS | got "Take over (you are starting)" |
| 225 | 10 Take over (incoming, before sign-in) | Help in English lists its 7 steps | 390px | PASS | 7 listed |
| 226 | 10 Take over pictures | topic 10 shows its 7 steps and pictures | 390px | PASS | 7 steps, 7 pictures loaded |
| 227 | 10 Take over (incoming, signed in) | no horizontal overflow | 390px | PASS | overflow 0px |
| 228 | 10 Take over (incoming, signed in) | guide buttons at least 40 px | 390px | PASS | ok |
| 229 | 10 Take over (incoming, signed in) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 230 | Till buttons (existing till UI, not changed) | 10 Take over (incoming, signed in): buttons at least 40 px | 390px | PASS | ok |
| 231 | 10 Take over (incoming, signed in) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 232 | 10 Take over (incoming, signed in) | Help opens topic 10 for this screen | 390px | PASS | got "Ambil alih shift (anda masuk)" |
| 233 | 10 Take over (incoming, signed in) | topic 10 lists its 7 steps | 390px | PASS | 7 listed |
| 234 | 10 Take over (incoming, signed in) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 235 | 10 Take over (incoming, signed in) | help closes with its own Close button | 390px | PASS |  |
| 236 | 10 Take over (incoming, signed in) | Help in English opens topic 10 | 390px | PASS | got "Take over (you are starting)" |
| 237 | 10 Take over (incoming, signed in) | Help in English lists its 7 steps | 390px | PASS | 7 listed |
| 238 | 1 Sign-in screen | no horizontal overflow | 360px | PASS | overflow 0px |
| 239 | 1 Sign-in screen | guide buttons at least 40 px | 360px | PASS | ok |
| 240 | 1 Sign-in screen | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 241 | Till buttons (existing till UI, not changed) | 1 Sign-in screen: buttons at least 40 px | 360px | PASS | ok |
| 242 | 1 Sign-in screen | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 243 | 1 Sign-in screen | Help opens topic 1 for this screen | 360px | PASS | got "Log masuk dengan PIN anda" |
| 244 | 1 Sign-in screen | topic 1 lists its 4 steps | 360px | PASS | 4 listed |
| 245 | 1 Sign-in screen | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 246 | 1 Sign-in screen | help closes with its own Close button | 360px | PASS |  |
| 247 | 1 Sign-in screen | Help in English opens topic 1 | 360px | PASS | got "Sign in with your PIN" |
| 248 | 1 Sign-in screen | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 249 | 1 Sign-in screen | EN switch changes the guide text | 360px | PASS |  |
| 250 | 1 Sign-in screen | BM switch changes the guide text back | 360px | PASS |  |
| 251 | 1 Sign-in screen | language choice is remembered after reload | 360px | PASS |  |
| 252 | 1 Topics | topic list (BM) shows all 13 topics and no test-mode topic | 360px | PASS | 13/13 listed; test-mode topic shown: false |
| 253 | 1 Topics | topic list (EN) shows all 13 topics and no test-mode topic | 360px | PASS | 13/13 listed; test-mode topic shown: false |
| 254 | 1 Topics | open topic 1 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 255 | 1 Topics | open topic 2 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 256 | 1 Topics | open topic 3 (15 steps, pictures load) | 360px | PASS | 15 steps, 15/15 pictures |
| 257 | 1 Topics | open topic 4 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 258 | 1 Topics | open topic 5 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 259 | 1 Topics | open topic 6 (7 steps, pictures load) | 360px | PASS | 7 steps, 7/7 pictures |
| 260 | 1 Topics | open topic 7 (6 steps, pictures load) | 360px | PASS | 6 steps, 6/6 pictures |
| 261 | 1 Topics | open topic 8 (6 steps, pictures load) | 360px | PASS | 6 steps, 6/6 pictures |
| 262 | 1 Topics | open topic 9 (9 steps, pictures load) | 360px | PASS | 9 steps, 9/9 pictures |
| 263 | 1 Topics | open topic 10 (7 steps, pictures load) | 360px | PASS | 7 steps, 7/7 pictures |
| 264 | 1 Topics | open topic 11 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 265 | 1 Topics | open topic 12 (8 steps, pictures load) | 360px | PASS | 8 steps, 8/8 pictures |
| 266 | 1 Topics | open topic 13 (8 steps, pictures load) | 360px | PASS | 8 steps, 8/8 pictures |
| 267 | 1 Walkthrough | walkthrough card 1 shows "Log masuk" | 360px | PASS | got "Log masuk" |
| 268 | 1 Walkthrough | walkthrough card 2 shows "Mula shift" | 360px | PASS | got "Mula shift" |
| 269 | 1 Walkthrough | walkthrough card 3 shows "Jual" | 360px | PASS | got "Jual" |
| 270 | 1 Walkthrough | walkthrough card 4 shows "Serah shift" | 360px | PASS | got "Serah shift" |
| 271 | 1 Walkthrough | walkthrough card 5 shows "Tamat hari" | 360px | PASS | got "Tamat hari" |
| 272 | 1 Walkthrough | walkthrough: Next to the end, then Done closes it | 360px | PASS |  |
| 273 | 1 Walkthrough | walkthrough reopens from Help and Skip closes it | 360px | PASS |  |
| 274 | 1 First sign-in | walkthrough opens by itself on the first sign-in | 360px | PASS | got "Log masuk" |
| 275 | 1 First sign-in | Skip mid-way closes the walkthrough | 360px | PASS |  |
| 276 | 1 First sign-in | walkthrough does not come back after it was seen | 360px | PASS |  |
| 277 | 1 Console and network | no console errors, failed requests or HTTP errors on the sign-in flow | 360px | PASS | none |
| 278 | 2 Home (owner) | no horizontal overflow | 360px | PASS | overflow 0px |
| 279 | 2 Home (owner) | guide buttons at least 40 px | 360px | PASS | ok |
| 280 | 2 Home (owner) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 281 | Till buttons (existing till UI, not changed) | 2 Home (owner): buttons at least 40 px | 360px | PASS | ok |
| 282 | 2 Home (owner) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 283 | 2 Home (owner) | Help opens the topic list on Home | 360px | PASS |  |
| 284 | 2 Home (owner) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 285 | 2 Home (owner) | help closes with its own Close button | 360px | PASS |  |
| 286 | 2 Home (owner) | Help in English shows the topic list | 360px | PASS | Help |
| 287 | 2 Home (owner) | EN switch changes the guide text | 360px | PASS |  |
| 288 | 2 Home (owner) | BM switch changes the guide text back | 360px | PASS |  |
| 289 | 2 Home (owner) | language choice is remembered after reload | 360px | PASS |  |
| 290 | 3 Sell | no horizontal overflow | 360px | PASS | overflow 0px |
| 291 | 3 Sell | guide buttons at least 40 px | 360px | PASS | ok |
| 292 | 3 Sell | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 293 | Till buttons (existing till UI, not changed) | 3 Sell: buttons at least 40 px | 360px | PASS | ok |
| 294 | 3 Sell | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 12 |
| 295 | 3 Sell | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 296 | 3 Sell | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 297 | 3 Sell | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 298 | 3 Sell | help closes with its own Close button | 360px | PASS |  |
| 299 | 3 Sell | Help in English opens topic 3 | 360px | PASS | got "Sell" |
| 300 | 3 Sell | Help in English lists its 15 steps | 360px | PASS | 15 listed |
| 301 | 3 Cart | no horizontal overflow | 360px | PASS | overflow 0px |
| 302 | 3 Cart | guide buttons at least 40 px | 360px | PASS | ok |
| 303 | 3 Cart | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 304 | Till buttons (existing till UI, not changed) | 3 Cart: buttons at least 40 px | 360px | PASS | ok |
| 305 | 3 Cart | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 306 | 3 Cart | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 307 | 3 Cart | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 308 | 3 Cart | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 309 | 3 Cart | help closes with its own Close button | 360px | PASS |  |
| 310 | 3 Cart | Help in English opens topic 3 | 360px | PASS | got "Sell" |
| 311 | 3 Cart | Help in English lists its 15 steps | 360px | PASS | 15 listed |
| 312 | 3 Payment | payment sheet opens | 360px | PASS |  |
| 313 | 3 Payment | complete a cash sale (mock accepts) | 360px | PASS |  |
| 314 | 5 Refill | no horizontal overflow | 360px | PASS | overflow 0px |
| 315 | 5 Refill | guide buttons at least 40 px | 360px | PASS | ok |
| 316 | 5 Refill | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 317 | Till buttons (existing till UI, not changed) | 5 Refill: buttons at least 40 px | 360px | PASS | ok |
| 318 | 5 Refill | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 319 | 5 Refill | Help opens topic 5 for this screen | 360px | PASS | got "Isi semula display" |
| 320 | 5 Refill | topic 5 lists its 4 steps | 360px | PASS | 4 listed |
| 321 | 5 Refill | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 322 | 5 Refill | help closes with its own Close button | 360px | PASS |  |
| 323 | 5 Refill | Help in English opens topic 5 | 360px | PASS | got "Refill the display" |
| 324 | 5 Refill | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 325 | 4 Void | no horizontal overflow | 360px | PASS | overflow 0px |
| 326 | 4 Void | guide buttons at least 40 px | 360px | PASS | ok |
| 327 | 4 Void | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 328 | Till buttons (existing till UI, not changed) | 4 Void: buttons at least 40 px | 360px | PASS | ok |
| 329 | 4 Void | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 330 | 4 Void | Help opens topic 4 for this screen | 360px | PASS | got "Batalkan jualan (Void)" |
| 331 | 4 Void | topic 4 lists its 4 steps | 360px | PASS | 4 listed |
| 332 | 4 Void | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 333 | 4 Void | help closes with its own Close button | 360px | PASS |  |
| 334 | 4 Void | Help in English opens topic 4 | 360px | PASS | got "Void a sale" |
| 335 | 4 Void | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 336 | 6 Damaged sock | no horizontal overflow | 360px | PASS | overflow 0px |
| 337 | 6 Damaged sock | guide buttons at least 40 px | 360px | PASS | ok |
| 338 | 6 Damaged sock | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 339 | Till buttons (existing till UI, not changed) | 6 Damaged sock: buttons at least 40 px | 360px | PASS | ok |
| 340 | 6 Damaged sock | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 341 | 6 Damaged sock | Help opens topic 6 for this screen | 360px | PASS | got "Sock rosak" |
| 342 | 6 Damaged sock | topic 6 lists its 7 steps | 360px | PASS | 7 listed |
| 343 | 6 Damaged sock | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 344 | 6 Damaged sock | help closes with its own Close button | 360px | PASS |  |
| 345 | 6 Damaged sock | Help in English opens topic 6 | 360px | PASS | got "Damaged sock" |
| 346 | 6 Damaged sock | Help in English lists its 7 steps | 360px | PASS | 7 listed |
| 347 | 7 Online exchange | no horizontal overflow | 360px | PASS | overflow 0px |
| 348 | 7 Online exchange | guide buttons at least 40 px | 360px | PASS | ok |
| 349 | 7 Online exchange | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 350 | Till buttons (existing till UI, not changed) | 7 Online exchange: buttons at least 40 px | 360px | PASS | ok |
| 351 | 7 Online exchange | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 352 | 7 Online exchange | Help opens topic 7 for this screen | 360px | PASS | got "Pertukaran online" |
| 353 | 7 Online exchange | topic 7 lists its 6 steps | 360px | PASS | 6 listed |
| 354 | 7 Online exchange | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 355 | 7 Online exchange | help closes with its own Close button | 360px | PASS |  |
| 356 | 7 Online exchange | Help in English opens topic 7 | 360px | PASS | got "Online exchange" |
| 357 | 7 Online exchange | Help in English lists its 6 steps | 360px | PASS | 6 listed |
| 358 | 8 Sync list | Sync list sheet opens | 360px | PASS |  |
| 359 | 9 Hand over (outgoing) opens 9A | no horizontal overflow | 360px | PASS | overflow 0px |
| 360 | 9 Hand over (outgoing) opens 9A | guide buttons at least 40 px | 360px | PASS | ok |
| 361 | 9 Hand over (outgoing) opens 9A | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 362 | Till buttons (existing till UI, not changed) | 9 Hand over (outgoing) opens 9A: buttons at least 40 px | 360px | PASS | ok |
| 363 | 9 Hand over (outgoing) opens 9A | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 364 | 9 Hand over (outgoing) opens 9A | Help opens topic 9 for this screen | 360px | PASS | got "Serah shift (anda keluar)" |
| 365 | 9 Hand over (outgoing) opens 9A | topic 9 lists its 9 steps | 360px | PASS | 9 listed |
| 366 | 9 Hand over (outgoing) opens 9A | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 367 | 9 Hand over (outgoing) opens 9A | help closes with its own Close button | 360px | PASS |  |
| 368 | 9 Hand over (outgoing) opens 9A | Help in English opens topic 9 | 360px | PASS | got "Hand over (you are leaving)" |
| 369 | 9 Hand over (outgoing) opens 9A | Help in English lists its 9 steps | 360px | PASS | 9 listed |
| 370 | 9 Hand over pictures | topic 9 shows its 9 steps and pictures | 360px | PASS | 9 steps, 9 pictures loaded |
| 371 | 9 Handover (outgoing) | every DISPLAY box starts empty (4 boxes) | 360px | PASS | all blank |
| 372 | 9 Handover (outgoing) | each DISPLAY box shows a grey "target" hint | 360px | PASS | target 6 / target 6 / target 6 |
| 373 | 9 Handover (outgoing) | submit stays disabled while boxes are blank | 360px | PASS |  |
| 374 | 12 End of day | no horizontal overflow | 360px | PASS | overflow 0px |
| 375 | 12 End of day | guide buttons at least 40 px | 360px | PASS | ok |
| 376 | 12 End of day | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 377 | Till buttons (existing till UI, not changed) | 12 End of day: buttons at least 40 px | 360px | PASS | ok |
| 378 | 12 End of day | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 379 | 12 End of day | Help opens topic 12 for this screen | 360px | PASS | got "Tamat hari" |
| 380 | 12 End of day | topic 12 lists its 8 steps | 360px | PASS | 8 listed |
| 381 | 12 End of day | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 382 | 12 End of day | help closes with its own Close button | 360px | PASS |  |
| 383 | 12 End of day | Help in English opens topic 12 | 360px | PASS | got "End of day" |
| 384 | 12 End of day | Help in English lists its 8 steps | 360px | PASS | 8 listed |
| 385 | 11 End of day | every DISPLAY box starts empty (4 boxes) | 360px | PASS | all blank |
| 386 | 11 End of day | each DISPLAY box shows a grey "target" hint | 360px | PASS | target 6 / target 6 / target 6 |
| 387 | 11 End of day | submit stays disabled while boxes are blank | 360px | PASS |  |
| 388 | 12 Shift result (after end of day) | no horizontal overflow | 360px | PASS | overflow 0px |
| 389 | 12 Shift result (after end of day) | guide buttons at least 40 px | 360px | PASS | ok |
| 390 | 12 Shift result (after end of day) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 391 | Till buttons (existing till UI, not changed) | 12 Shift result (after end of day): buttons at least 40 px | 360px | PASS | ok |
| 392 | 12 Shift result (after end of day) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 393 | 12 Shift result (after end of day) | Help opens topic 12 for this screen | 360px | PASS | got "Tamat hari" |
| 394 | 12 Shift result (after end of day) | topic 12 lists its 8 steps | 360px | PASS | 8 listed |
| 395 | 12 Shift result (after end of day) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 396 | 12 Shift result (after end of day) | help closes with its own Close button | 360px | PASS |  |
| 397 | 12 Shift result (after end of day) | Help in English opens topic 12 | 360px | PASS | got "End of day" |
| 398 | 12 Shift result (after end of day) | Help in English lists its 8 steps | 360px | PASS | 8 listed |
| 399 | 1 Console and network | no console errors, failed requests or HTTP errors on the till | 360px | PASS | none |
| 400 | 2 Start shift (no shift open) | no horizontal overflow | 360px | PASS | overflow 0px |
| 401 | 2 Start shift (no shift open) | guide buttons at least 40 px | 360px | PASS | ok |
| 402 | 2 Start shift (no shift open) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 403 | Till buttons (existing till UI, not changed) | 2 Start shift (no shift open): buttons at least 40 px | 360px | PASS | ok |
| 404 | 2 Start shift (no shift open) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 405 | 2 Start shift (no shift open) | Help opens the topic list on Home | 360px | PASS |  |
| 406 | 2 Start shift (no shift open) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 407 | 2 Start shift (no shift open) | help closes with its own Close button | 360px | PASS |  |
| 408 | 2 Start shift (no shift open) | Help in English shows the topic list | 360px | PASS | Help |
| 409 | 2 Start shift screen | no horizontal overflow | 360px | PASS | overflow 0px |
| 410 | 2 Start shift screen | guide buttons at least 40 px | 360px | PASS | ok |
| 411 | 2 Start shift screen | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 412 | Till buttons (existing till UI, not changed) | 2 Start shift screen: buttons at least 40 px | 360px | PASS | ok |
| 413 | 2 Start shift screen | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 414 | 2 Start shift screen | Help opens topic 2 for this screen | 360px | PASS | got "Mula shift anda" |
| 415 | 2 Start shift screen | topic 2 lists its 4 steps | 360px | PASS | 4 listed |
| 416 | 2 Start shift screen | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 417 | 2 Start shift screen | help closes with its own Close button | 360px | PASS |  |
| 418 | 2 Start shift screen | Help in English opens topic 2 | 360px | PASS | got "Start your shift" |
| 419 | 2 Start shift screen | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 420 | 11 This is <name>'s shift | no horizontal overflow | 360px | PASS | overflow 0px |
| 421 | 11 This is <name>'s shift | guide buttons at least 40 px | 360px | PASS | ok |
| 422 | 11 This is <name>'s shift | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 423 | Till buttons (existing till UI, not changed) | 11 This is <name>'s shift: buttons at least 40 px | 360px | PASS | ok |
| 424 | 11 This is <name>'s shift | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 425 | 11 This is <name>'s shift | Help opens topic 11 for this screen | 360px | PASS | got ""Ini shift <nama>"" |
| 426 | 11 This is <name>'s shift | topic 11 lists its 4 steps | 360px | PASS | 4 listed |
| 427 | 11 This is <name>'s shift | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 428 | 11 This is <name>'s shift | help closes with its own Close button | 360px | PASS |  |
| 429 | 11 This is <name>'s shift | Help in English opens topic 11 | 360px | PASS | got ""This is <name>'s shift"" |
| 430 | 11 This is <name>'s shift | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 431 | Test mode (team only) | orange TEST MODE banner shows, as before | 360px | PASS |  |
| 432 | Test mode (team only): Home | no horizontal overflow | 360px | PASS | overflow 0px |
| 433 | Test mode (team only): Home | guide buttons at least 40 px | 360px | PASS | ok |
| 434 | Test mode (team only): Home | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 435 | Till buttons (existing till UI, not changed) | Test mode (team only): Home: buttons at least 40 px | 360px | PASS | ok |
| 436 | Test mode (team only): Home | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 58 |
| 437 | Test mode (team only): Home | Help opens the topic list on Home | 360px | PASS |  |
| 438 | Test mode (team only): Home | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 439 | Test mode (team only): Home | help closes with its own Close button | 360px | PASS |  |
| 440 | Test mode (team only): Home | Help in English shows the topic list | 360px | PASS | Help |
| 441 | Test mode (team only): Sell | no horizontal overflow | 360px | PASS | overflow 0px |
| 442 | Test mode (team only): Sell | guide buttons at least 40 px | 360px | PASS | ok |
| 443 | Test mode (team only): Sell | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 444 | Till buttons (existing till UI, not changed) | Test mode (team only): Sell: buttons at least 40 px | 360px | PASS | ok |
| 445 | Test mode (team only): Sell | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 60 |
| 446 | Test mode (team only): Sell | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 447 | Test mode (team only): Sell | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 448 | Test mode (team only): Sell | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 449 | Test mode (team only): Sell | help closes with its own Close button | 360px | PASS |  |
| 450 | Test mode (team only): Sell | Help in English opens topic 3 | 360px | PASS | got "Sell" |
| 451 | Test mode (team only): Sell | Help in English lists its 15 steps | 360px | PASS | 15 listed |
| 452 | 10 Take over (incoming, before sign-in) | no horizontal overflow | 360px | PASS | overflow 0px |
| 453 | 10 Take over (incoming, before sign-in) | guide buttons at least 40 px | 360px | PASS | ok |
| 454 | 10 Take over (incoming, before sign-in) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 455 | Till buttons (existing till UI, not changed) | 10 Take over (incoming, before sign-in): buttons at least 40 px | 360px | PASS | ok |
| 456 | 10 Take over (incoming, before sign-in) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 457 | 10 Take over (incoming, before sign-in) | Help opens topic 10 for this screen | 360px | PASS | got "Ambil alih shift (anda masuk)" |
| 458 | 10 Take over (incoming, before sign-in) | topic 10 lists its 7 steps | 360px | PASS | 7 listed |
| 459 | 10 Take over (incoming, before sign-in) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 460 | 10 Take over (incoming, before sign-in) | help closes with its own Close button | 360px | PASS |  |
| 461 | 10 Take over (incoming, before sign-in) | Help in English opens topic 10 | 360px | PASS | got "Take over (you are starting)" |
| 462 | 10 Take over (incoming, before sign-in) | Help in English lists its 7 steps | 360px | PASS | 7 listed |
| 463 | 10 Take over pictures | topic 10 shows its 7 steps and pictures | 360px | PASS | 7 steps, 7 pictures loaded |
| 464 | 10 Take over (incoming, signed in) | no horizontal overflow | 360px | PASS | overflow 0px |
| 465 | 10 Take over (incoming, signed in) | guide buttons at least 40 px | 360px | PASS | ok |
| 466 | 10 Take over (incoming, signed in) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 467 | Till buttons (existing till UI, not changed) | 10 Take over (incoming, signed in): buttons at least 40 px | 360px | PASS | ok |
| 468 | 10 Take over (incoming, signed in) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 469 | 10 Take over (incoming, signed in) | Help opens topic 10 for this screen | 360px | PASS | got "Ambil alih shift (anda masuk)" |
| 470 | 10 Take over (incoming, signed in) | topic 10 lists its 7 steps | 360px | PASS | 7 listed |
| 471 | 10 Take over (incoming, signed in) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 472 | 10 Take over (incoming, signed in) | help closes with its own Close button | 360px | PASS |  |
| 473 | 10 Take over (incoming, signed in) | Help in English opens topic 10 | 360px | PASS | got "Take over (you are starting)" |
| 474 | 10 Take over (incoming, signed in) | Help in English lists its 7 steps | 360px | PASS | 7 listed |
