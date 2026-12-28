# Central Market till guide: test results

Run 2026-12-28T09:28:25.857Z against http://localhost:3100. Viewports: 390px, 360px.
Result: 476 PASS, 0 FAIL.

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
| 15 | 1 Topics | topic list (BM) shows all 14 topics and no test-mode topic | 390px | PASS | 14/14 listed; test-mode topic shown: false |
| 16 | 1 Topics | topic list (EN) shows all 14 topics and no test-mode topic | 390px | PASS | 14/14 listed; test-mode topic shown: false |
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
| 30 | 1 Topics | open topic 14 (9 steps, pictures load) | 390px | PASS | 9 steps, 9/9 pictures |
| 31 | 1 Walkthrough | walkthrough card 1 shows "Log masuk" | 390px | PASS | got "Log masuk" |
| 32 | 1 Walkthrough | walkthrough card 2 shows "Mula shift" | 390px | PASS | got "Mula shift" |
| 33 | 1 Walkthrough | walkthrough card 3 shows "Jual" | 390px | PASS | got "Jual" |
| 34 | 1 Walkthrough | walkthrough card 4 shows "Serah shift" | 390px | PASS | got "Serah shift" |
| 35 | 1 Walkthrough | walkthrough card 5 shows "Tamat hari" | 390px | PASS | got "Tamat hari" |
| 36 | 1 Walkthrough | walkthrough: Next to the end, then Done closes it | 390px | PASS |  |
| 37 | 1 Walkthrough | walkthrough reopens from Help and Skip closes it | 390px | PASS |  |
| 38 | 1 First sign-in | walkthrough opens by itself on the first sign-in | 390px | PASS | got "Log masuk" |
| 39 | 1 First sign-in | Skip mid-way closes the walkthrough | 390px | PASS |  |
| 40 | 1 First sign-in | walkthrough does not come back after it was seen | 390px | PASS |  |
| 41 | 1 Console and network | no console errors, failed requests or HTTP errors on the sign-in flow | 390px | PASS | none |
| 42 | 2 Home (owner) | no horizontal overflow | 390px | PASS | overflow 0px |
| 43 | 2 Home (owner) | guide buttons at least 40 px | 390px | PASS | ok |
| 44 | 2 Home (owner) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 45 | Till buttons (existing till UI, not changed) | 2 Home (owner): buttons at least 40 px | 390px | PASS | ok |
| 46 | 2 Home (owner) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 47 | 2 Home (owner) | Help opens the topic list on Home | 390px | PASS |  |
| 48 | 2 Home (owner) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 49 | 2 Home (owner) | help closes with its own Close button | 390px | PASS |  |
| 50 | 2 Home (owner) | Help in English shows the topic list | 390px | PASS | Help |
| 51 | 2 Home (owner) | EN switch changes the guide text | 390px | PASS |  |
| 52 | 2 Home (owner) | BM switch changes the guide text back | 390px | PASS |  |
| 53 | 2 Home (owner) | language choice is remembered after reload | 390px | PASS |  |
| 54 | 3 Sell | no horizontal overflow | 390px | PASS | overflow 0px |
| 55 | 3 Sell | guide buttons at least 40 px | 390px | PASS | ok |
| 56 | 3 Sell | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 57 | Till buttons (existing till UI, not changed) | 3 Sell: buttons at least 40 px | 390px | PASS | ok |
| 58 | 3 Sell | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 12 |
| 59 | 3 Sell | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 60 | 3 Sell | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 61 | 3 Sell | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 62 | 3 Sell | help closes with its own Close button | 390px | PASS |  |
| 63 | 3 Sell | Help in English opens topic 3 | 390px | PASS | got "Sell" |
| 64 | 3 Sell | Help in English lists its 15 steps | 390px | PASS | 15 listed |
| 65 | 3 Cart | no horizontal overflow | 390px | PASS | overflow 0px |
| 66 | 3 Cart | guide buttons at least 40 px | 390px | PASS | ok |
| 67 | 3 Cart | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 68 | Till buttons (existing till UI, not changed) | 3 Cart: buttons at least 40 px | 390px | PASS | ok |
| 69 | 3 Cart | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 70 | 3 Cart | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 71 | 3 Cart | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 72 | 3 Cart | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 73 | 3 Cart | help closes with its own Close button | 390px | PASS |  |
| 74 | 3 Cart | Help in English opens topic 3 | 390px | PASS | got "Sell" |
| 75 | 3 Cart | Help in English lists its 15 steps | 390px | PASS | 15 listed |
| 76 | 3 Payment | payment sheet opens | 390px | PASS |  |
| 77 | 3 Payment | complete a cash sale (mock accepts) | 390px | PASS |  |
| 78 | 5 Refill | no horizontal overflow | 390px | PASS | overflow 0px |
| 79 | 5 Refill | guide buttons at least 40 px | 390px | PASS | ok |
| 80 | 5 Refill | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 81 | Till buttons (existing till UI, not changed) | 5 Refill: buttons at least 40 px | 390px | PASS | ok |
| 82 | 5 Refill | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 83 | 5 Refill | Help opens topic 5 for this screen | 390px | PASS | got "Isi semula display" |
| 84 | 5 Refill | topic 5 lists its 4 steps | 390px | PASS | 4 listed |
| 85 | 5 Refill | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 86 | 5 Refill | help closes with its own Close button | 390px | PASS |  |
| 87 | 5 Refill | Help in English opens topic 5 | 390px | PASS | got "Refill the display" |
| 88 | 5 Refill | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 89 | 4 Void | no horizontal overflow | 390px | PASS | overflow 0px |
| 90 | 4 Void | guide buttons at least 40 px | 390px | PASS | ok |
| 91 | 4 Void | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 92 | Till buttons (existing till UI, not changed) | 4 Void: buttons at least 40 px | 390px | PASS | ok |
| 93 | 4 Void | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 94 | 4 Void | Help opens topic 4 for this screen | 390px | PASS | got "Batalkan jualan (Void)" |
| 95 | 4 Void | topic 4 lists its 4 steps | 390px | PASS | 4 listed |
| 96 | 4 Void | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 97 | 4 Void | help closes with its own Close button | 390px | PASS |  |
| 98 | 4 Void | Help in English opens topic 4 | 390px | PASS | got "Void a sale" |
| 99 | 4 Void | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 100 | 6 Damaged sock | no horizontal overflow | 390px | PASS | overflow 0px |
| 101 | 6 Damaged sock | guide buttons at least 40 px | 390px | PASS | ok |
| 102 | 6 Damaged sock | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 103 | Till buttons (existing till UI, not changed) | 6 Damaged sock: buttons at least 40 px | 390px | PASS | ok |
| 104 | 6 Damaged sock | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 105 | 6 Damaged sock | Help opens topic 6 for this screen | 390px | PASS | got "Sock rosak" |
| 106 | 6 Damaged sock | topic 6 lists its 7 steps | 390px | PASS | 7 listed |
| 107 | 6 Damaged sock | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 108 | 6 Damaged sock | help closes with its own Close button | 390px | PASS |  |
| 109 | 6 Damaged sock | Help in English opens topic 6 | 390px | PASS | got "Damaged sock" |
| 110 | 6 Damaged sock | Help in English lists its 7 steps | 390px | PASS | 7 listed |
| 111 | 7 Online exchange | no horizontal overflow | 390px | PASS | overflow 0px |
| 112 | 7 Online exchange | guide buttons at least 40 px | 390px | PASS | ok |
| 113 | 7 Online exchange | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 114 | Till buttons (existing till UI, not changed) | 7 Online exchange: buttons at least 40 px | 390px | PASS | ok |
| 115 | 7 Online exchange | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 116 | 7 Online exchange | Help opens topic 7 for this screen | 390px | PASS | got "Pertukaran online" |
| 117 | 7 Online exchange | topic 7 lists its 6 steps | 390px | PASS | 6 listed |
| 118 | 7 Online exchange | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 119 | 7 Online exchange | help closes with its own Close button | 390px | PASS |  |
| 120 | 7 Online exchange | Help in English opens topic 7 | 390px | PASS | got "Online exchange" |
| 121 | 7 Online exchange | Help in English lists its 6 steps | 390px | PASS | 6 listed |
| 122 | 8 Sync list | Sync list sheet opens | 390px | PASS |  |
| 123 | 9 Hand over (outgoing) opens 9A | no horizontal overflow | 390px | PASS | overflow 0px |
| 124 | 9 Hand over (outgoing) opens 9A | guide buttons at least 40 px | 390px | PASS | ok |
| 125 | 9 Hand over (outgoing) opens 9A | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 126 | Till buttons (existing till UI, not changed) | 9 Hand over (outgoing) opens 9A: buttons at least 40 px | 390px | PASS | ok |
| 127 | 9 Hand over (outgoing) opens 9A | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 128 | 9 Hand over (outgoing) opens 9A | Help opens topic 9 for this screen | 390px | PASS | got "Serah shift (anda keluar)" |
| 129 | 9 Hand over (outgoing) opens 9A | topic 9 lists its 9 steps | 390px | PASS | 9 listed |
| 130 | 9 Hand over (outgoing) opens 9A | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 131 | 9 Hand over (outgoing) opens 9A | help closes with its own Close button | 390px | PASS |  |
| 132 | 9 Hand over (outgoing) opens 9A | Help in English opens topic 9 | 390px | PASS | got "Hand over (you are leaving)" |
| 133 | 9 Hand over (outgoing) opens 9A | Help in English lists its 9 steps | 390px | PASS | 9 listed |
| 134 | 9 Hand over pictures | topic 9 shows its 9 steps and pictures | 390px | PASS | 9 steps, 9 pictures loaded |
| 135 | 9 Handover (outgoing) | every DISPLAY box starts empty (4 boxes) | 390px | PASS | all blank |
| 136 | 9 Handover (outgoing) | each DISPLAY box shows a grey "target" hint | 390px | PASS | target 6 / target 6 / target 6 |
| 137 | 9 Handover (outgoing) | submit stays disabled while boxes are blank | 390px | PASS |  |
| 138 | 12 End of day | no horizontal overflow | 390px | PASS | overflow 0px |
| 139 | 12 End of day | guide buttons at least 40 px | 390px | PASS | ok |
| 140 | 12 End of day | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 141 | Till buttons (existing till UI, not changed) | 12 End of day: buttons at least 40 px | 390px | PASS | ok |
| 142 | 12 End of day | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 143 | 12 End of day | Help opens topic 12 for this screen | 390px | PASS | got "Tamat hari" |
| 144 | 12 End of day | topic 12 lists its 8 steps | 390px | PASS | 8 listed |
| 145 | 12 End of day | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 146 | 12 End of day | help closes with its own Close button | 390px | PASS |  |
| 147 | 12 End of day | Help in English opens topic 12 | 390px | PASS | got "End of day" |
| 148 | 12 End of day | Help in English lists its 8 steps | 390px | PASS | 8 listed |
| 149 | 11 End of day | every DISPLAY box starts empty (4 boxes) | 390px | PASS | all blank |
| 150 | 11 End of day | each DISPLAY box shows a grey "target" hint | 390px | PASS | target 6 / target 6 / target 6 |
| 151 | 11 End of day | submit stays disabled while boxes are blank | 390px | PASS |  |
| 152 | 12 Shift result (after end of day) | no horizontal overflow | 390px | PASS | overflow 0px |
| 153 | 12 Shift result (after end of day) | guide buttons at least 40 px | 390px | PASS | ok |
| 154 | 12 Shift result (after end of day) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 155 | Till buttons (existing till UI, not changed) | 12 Shift result (after end of day): buttons at least 40 px | 390px | PASS | ok |
| 156 | 12 Shift result (after end of day) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 157 | 12 Shift result (after end of day) | Help opens topic 12 for this screen | 390px | PASS | got "Tamat hari" |
| 158 | 12 Shift result (after end of day) | topic 12 lists its 8 steps | 390px | PASS | 8 listed |
| 159 | 12 Shift result (after end of day) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 160 | 12 Shift result (after end of day) | help closes with its own Close button | 390px | PASS |  |
| 161 | 12 Shift result (after end of day) | Help in English opens topic 12 | 390px | PASS | got "End of day" |
| 162 | 12 Shift result (after end of day) | Help in English lists its 8 steps | 390px | PASS | 8 listed |
| 163 | 1 Console and network | no console errors, failed requests or HTTP errors on the till | 390px | PASS | none |
| 164 | 2 Start shift (no shift open) | no horizontal overflow | 390px | PASS | overflow 0px |
| 165 | 2 Start shift (no shift open) | guide buttons at least 40 px | 390px | PASS | ok |
| 166 | 2 Start shift (no shift open) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 167 | Till buttons (existing till UI, not changed) | 2 Start shift (no shift open): buttons at least 40 px | 390px | PASS | ok |
| 168 | 2 Start shift (no shift open) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 169 | 2 Start shift (no shift open) | Help opens the topic list on Home | 390px | PASS |  |
| 170 | 2 Start shift (no shift open) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 171 | 2 Start shift (no shift open) | help closes with its own Close button | 390px | PASS |  |
| 172 | 2 Start shift (no shift open) | Help in English shows the topic list | 390px | PASS | Help |
| 173 | 2 Start shift screen | no horizontal overflow | 390px | PASS | overflow 0px |
| 174 | 2 Start shift screen | guide buttons at least 40 px | 390px | PASS | ok |
| 175 | 2 Start shift screen | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 176 | Till buttons (existing till UI, not changed) | 2 Start shift screen: buttons at least 40 px | 390px | PASS | ok |
| 177 | 2 Start shift screen | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 178 | 2 Start shift screen | Help opens topic 2 for this screen | 390px | PASS | got "Mula shift anda" |
| 179 | 2 Start shift screen | topic 2 lists its 4 steps | 390px | PASS | 4 listed |
| 180 | 2 Start shift screen | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 181 | 2 Start shift screen | help closes with its own Close button | 390px | PASS |  |
| 182 | 2 Start shift screen | Help in English opens topic 2 | 390px | PASS | got "Start your shift" |
| 183 | 2 Start shift screen | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 184 | 11 This is <name>'s shift | no horizontal overflow | 390px | PASS | overflow 0px |
| 185 | 11 This is <name>'s shift | guide buttons at least 40 px | 390px | PASS | ok |
| 186 | 11 This is <name>'s shift | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 187 | Till buttons (existing till UI, not changed) | 11 This is <name>'s shift: buttons at least 40 px | 390px | PASS | ok |
| 188 | 11 This is <name>'s shift | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 189 | 11 This is <name>'s shift | Help opens topic 11 for this screen | 390px | PASS | got ""Ini shift <nama>"" |
| 190 | 11 This is <name>'s shift | topic 11 lists its 4 steps | 390px | PASS | 4 listed |
| 191 | 11 This is <name>'s shift | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 192 | 11 This is <name>'s shift | help closes with its own Close button | 390px | PASS |  |
| 193 | 11 This is <name>'s shift | Help in English opens topic 11 | 390px | PASS | got ""This is <name>'s shift"" |
| 194 | 11 This is <name>'s shift | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 195 | Test mode (team only) | orange TEST MODE banner shows, as before | 390px | PASS |  |
| 196 | Test mode (team only): Home | no horizontal overflow | 390px | PASS | overflow 0px |
| 197 | Test mode (team only): Home | guide buttons at least 40 px | 390px | PASS | ok |
| 198 | Test mode (team only): Home | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 199 | Till buttons (existing till UI, not changed) | Test mode (team only): Home: buttons at least 40 px | 390px | PASS | ok |
| 200 | Test mode (team only): Home | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 58 |
| 201 | Test mode (team only): Home | Help opens the topic list on Home | 390px | PASS |  |
| 202 | Test mode (team only): Home | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 203 | Test mode (team only): Home | help closes with its own Close button | 390px | PASS |  |
| 204 | Test mode (team only): Home | Help in English shows the topic list | 390px | PASS | Help |
| 205 | Test mode (team only): Sell | no horizontal overflow | 390px | PASS | overflow 0px |
| 206 | Test mode (team only): Sell | guide buttons at least 40 px | 390px | PASS | ok |
| 207 | Test mode (team only): Sell | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 208 | Till buttons (existing till UI, not changed) | Test mode (team only): Sell: buttons at least 40 px | 390px | PASS | ok |
| 209 | Test mode (team only): Sell | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 60 |
| 210 | Test mode (team only): Sell | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 211 | Test mode (team only): Sell | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 212 | Test mode (team only): Sell | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 213 | Test mode (team only): Sell | help closes with its own Close button | 390px | PASS |  |
| 214 | Test mode (team only): Sell | Help in English opens topic 3 | 390px | PASS | got "Sell" |
| 215 | Test mode (team only): Sell | Help in English lists its 15 steps | 390px | PASS | 15 listed |
| 216 | 10 Take over (incoming, before sign-in) | no horizontal overflow | 390px | PASS | overflow 0px |
| 217 | 10 Take over (incoming, before sign-in) | guide buttons at least 40 px | 390px | PASS | ok |
| 218 | 10 Take over (incoming, before sign-in) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 219 | Till buttons (existing till UI, not changed) | 10 Take over (incoming, before sign-in): buttons at least 40 px | 390px | PASS | ok |
| 220 | 10 Take over (incoming, before sign-in) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 221 | 10 Take over (incoming, before sign-in) | Help opens topic 10 for this screen | 390px | PASS | got "Ambil alih shift (anda masuk)" |
| 222 | 10 Take over (incoming, before sign-in) | topic 10 lists its 7 steps | 390px | PASS | 7 listed |
| 223 | 10 Take over (incoming, before sign-in) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 224 | 10 Take over (incoming, before sign-in) | help closes with its own Close button | 390px | PASS |  |
| 225 | 10 Take over (incoming, before sign-in) | Help in English opens topic 10 | 390px | PASS | got "Take over (you are starting)" |
| 226 | 10 Take over (incoming, before sign-in) | Help in English lists its 7 steps | 390px | PASS | 7 listed |
| 227 | 10 Take over pictures | topic 10 shows its 7 steps and pictures | 390px | PASS | 7 steps, 7 pictures loaded |
| 228 | 10 Take over (incoming, signed in) | no horizontal overflow | 390px | PASS | overflow 0px |
| 229 | 10 Take over (incoming, signed in) | guide buttons at least 40 px | 390px | PASS | ok |
| 230 | 10 Take over (incoming, signed in) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 231 | Till buttons (existing till UI, not changed) | 10 Take over (incoming, signed in): buttons at least 40 px | 390px | PASS | ok |
| 232 | 10 Take over (incoming, signed in) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 233 | 10 Take over (incoming, signed in) | Help opens topic 10 for this screen | 390px | PASS | got "Ambil alih shift (anda masuk)" |
| 234 | 10 Take over (incoming, signed in) | topic 10 lists its 7 steps | 390px | PASS | 7 listed |
| 235 | 10 Take over (incoming, signed in) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 236 | 10 Take over (incoming, signed in) | help closes with its own Close button | 390px | PASS |  |
| 237 | 10 Take over (incoming, signed in) | Help in English opens topic 10 | 390px | PASS | got "Take over (you are starting)" |
| 238 | 10 Take over (incoming, signed in) | Help in English lists its 7 steps | 390px | PASS | 7 listed |
| 239 | 1 Sign-in screen | no horizontal overflow | 360px | PASS | overflow 0px |
| 240 | 1 Sign-in screen | guide buttons at least 40 px | 360px | PASS | ok |
| 241 | 1 Sign-in screen | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 242 | Till buttons (existing till UI, not changed) | 1 Sign-in screen: buttons at least 40 px | 360px | PASS | ok |
| 243 | 1 Sign-in screen | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 244 | 1 Sign-in screen | Help opens topic 1 for this screen | 360px | PASS | got "Log masuk dengan PIN anda" |
| 245 | 1 Sign-in screen | topic 1 lists its 4 steps | 360px | PASS | 4 listed |
| 246 | 1 Sign-in screen | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 247 | 1 Sign-in screen | help closes with its own Close button | 360px | PASS |  |
| 248 | 1 Sign-in screen | Help in English opens topic 1 | 360px | PASS | got "Sign in with your PIN" |
| 249 | 1 Sign-in screen | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 250 | 1 Sign-in screen | EN switch changes the guide text | 360px | PASS |  |
| 251 | 1 Sign-in screen | BM switch changes the guide text back | 360px | PASS |  |
| 252 | 1 Sign-in screen | language choice is remembered after reload | 360px | PASS |  |
| 253 | 1 Topics | topic list (BM) shows all 14 topics and no test-mode topic | 360px | PASS | 14/14 listed; test-mode topic shown: false |
| 254 | 1 Topics | topic list (EN) shows all 14 topics and no test-mode topic | 360px | PASS | 14/14 listed; test-mode topic shown: false |
| 255 | 1 Topics | open topic 1 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 256 | 1 Topics | open topic 2 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 257 | 1 Topics | open topic 3 (15 steps, pictures load) | 360px | PASS | 15 steps, 15/15 pictures |
| 258 | 1 Topics | open topic 4 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 259 | 1 Topics | open topic 5 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 260 | 1 Topics | open topic 6 (7 steps, pictures load) | 360px | PASS | 7 steps, 7/7 pictures |
| 261 | 1 Topics | open topic 7 (6 steps, pictures load) | 360px | PASS | 6 steps, 6/6 pictures |
| 262 | 1 Topics | open topic 8 (6 steps, pictures load) | 360px | PASS | 6 steps, 6/6 pictures |
| 263 | 1 Topics | open topic 9 (9 steps, pictures load) | 360px | PASS | 9 steps, 9/9 pictures |
| 264 | 1 Topics | open topic 10 (7 steps, pictures load) | 360px | PASS | 7 steps, 7/7 pictures |
| 265 | 1 Topics | open topic 11 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 266 | 1 Topics | open topic 12 (8 steps, pictures load) | 360px | PASS | 8 steps, 8/8 pictures |
| 267 | 1 Topics | open topic 13 (8 steps, pictures load) | 360px | PASS | 8 steps, 8/8 pictures |
| 268 | 1 Topics | open topic 14 (9 steps, pictures load) | 360px | PASS | 9 steps, 9/9 pictures |
| 269 | 1 Walkthrough | walkthrough card 1 shows "Log masuk" | 360px | PASS | got "Log masuk" |
| 270 | 1 Walkthrough | walkthrough card 2 shows "Mula shift" | 360px | PASS | got "Mula shift" |
| 271 | 1 Walkthrough | walkthrough card 3 shows "Jual" | 360px | PASS | got "Jual" |
| 272 | 1 Walkthrough | walkthrough card 4 shows "Serah shift" | 360px | PASS | got "Serah shift" |
| 273 | 1 Walkthrough | walkthrough card 5 shows "Tamat hari" | 360px | PASS | got "Tamat hari" |
| 274 | 1 Walkthrough | walkthrough: Next to the end, then Done closes it | 360px | PASS |  |
| 275 | 1 Walkthrough | walkthrough reopens from Help and Skip closes it | 360px | PASS |  |
| 276 | 1 First sign-in | walkthrough opens by itself on the first sign-in | 360px | PASS | got "Log masuk" |
| 277 | 1 First sign-in | Skip mid-way closes the walkthrough | 360px | PASS |  |
| 278 | 1 First sign-in | walkthrough does not come back after it was seen | 360px | PASS |  |
| 279 | 1 Console and network | no console errors, failed requests or HTTP errors on the sign-in flow | 360px | PASS | none |
| 280 | 2 Home (owner) | no horizontal overflow | 360px | PASS | overflow 0px |
| 281 | 2 Home (owner) | guide buttons at least 40 px | 360px | PASS | ok |
| 282 | 2 Home (owner) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 283 | Till buttons (existing till UI, not changed) | 2 Home (owner): buttons at least 40 px | 360px | PASS | ok |
| 284 | 2 Home (owner) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 285 | 2 Home (owner) | Help opens the topic list on Home | 360px | PASS |  |
| 286 | 2 Home (owner) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 287 | 2 Home (owner) | help closes with its own Close button | 360px | PASS |  |
| 288 | 2 Home (owner) | Help in English shows the topic list | 360px | PASS | Help |
| 289 | 2 Home (owner) | EN switch changes the guide text | 360px | PASS |  |
| 290 | 2 Home (owner) | BM switch changes the guide text back | 360px | PASS |  |
| 291 | 2 Home (owner) | language choice is remembered after reload | 360px | PASS |  |
| 292 | 3 Sell | no horizontal overflow | 360px | PASS | overflow 0px |
| 293 | 3 Sell | guide buttons at least 40 px | 360px | PASS | ok |
| 294 | 3 Sell | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 295 | Till buttons (existing till UI, not changed) | 3 Sell: buttons at least 40 px | 360px | PASS | ok |
| 296 | 3 Sell | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 12 |
| 297 | 3 Sell | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 298 | 3 Sell | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 299 | 3 Sell | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 300 | 3 Sell | help closes with its own Close button | 360px | PASS |  |
| 301 | 3 Sell | Help in English opens topic 3 | 360px | PASS | got "Sell" |
| 302 | 3 Sell | Help in English lists its 15 steps | 360px | PASS | 15 listed |
| 303 | 3 Cart | no horizontal overflow | 360px | PASS | overflow 0px |
| 304 | 3 Cart | guide buttons at least 40 px | 360px | PASS | ok |
| 305 | 3 Cart | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 306 | Till buttons (existing till UI, not changed) | 3 Cart: buttons at least 40 px | 360px | PASS | ok |
| 307 | 3 Cart | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 308 | 3 Cart | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 309 | 3 Cart | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 310 | 3 Cart | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 311 | 3 Cart | help closes with its own Close button | 360px | PASS |  |
| 312 | 3 Cart | Help in English opens topic 3 | 360px | PASS | got "Sell" |
| 313 | 3 Cart | Help in English lists its 15 steps | 360px | PASS | 15 listed |
| 314 | 3 Payment | payment sheet opens | 360px | PASS |  |
| 315 | 3 Payment | complete a cash sale (mock accepts) | 360px | PASS |  |
| 316 | 5 Refill | no horizontal overflow | 360px | PASS | overflow 0px |
| 317 | 5 Refill | guide buttons at least 40 px | 360px | PASS | ok |
| 318 | 5 Refill | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 319 | Till buttons (existing till UI, not changed) | 5 Refill: buttons at least 40 px | 360px | PASS | ok |
| 320 | 5 Refill | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 321 | 5 Refill | Help opens topic 5 for this screen | 360px | PASS | got "Isi semula display" |
| 322 | 5 Refill | topic 5 lists its 4 steps | 360px | PASS | 4 listed |
| 323 | 5 Refill | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 324 | 5 Refill | help closes with its own Close button | 360px | PASS |  |
| 325 | 5 Refill | Help in English opens topic 5 | 360px | PASS | got "Refill the display" |
| 326 | 5 Refill | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 327 | 4 Void | no horizontal overflow | 360px | PASS | overflow 0px |
| 328 | 4 Void | guide buttons at least 40 px | 360px | PASS | ok |
| 329 | 4 Void | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 330 | Till buttons (existing till UI, not changed) | 4 Void: buttons at least 40 px | 360px | PASS | ok |
| 331 | 4 Void | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 332 | 4 Void | Help opens topic 4 for this screen | 360px | PASS | got "Batalkan jualan (Void)" |
| 333 | 4 Void | topic 4 lists its 4 steps | 360px | PASS | 4 listed |
| 334 | 4 Void | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 335 | 4 Void | help closes with its own Close button | 360px | PASS |  |
| 336 | 4 Void | Help in English opens topic 4 | 360px | PASS | got "Void a sale" |
| 337 | 4 Void | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 338 | 6 Damaged sock | no horizontal overflow | 360px | PASS | overflow 0px |
| 339 | 6 Damaged sock | guide buttons at least 40 px | 360px | PASS | ok |
| 340 | 6 Damaged sock | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 341 | Till buttons (existing till UI, not changed) | 6 Damaged sock: buttons at least 40 px | 360px | PASS | ok |
| 342 | 6 Damaged sock | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 343 | 6 Damaged sock | Help opens topic 6 for this screen | 360px | PASS | got "Sock rosak" |
| 344 | 6 Damaged sock | topic 6 lists its 7 steps | 360px | PASS | 7 listed |
| 345 | 6 Damaged sock | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 346 | 6 Damaged sock | help closes with its own Close button | 360px | PASS |  |
| 347 | 6 Damaged sock | Help in English opens topic 6 | 360px | PASS | got "Damaged sock" |
| 348 | 6 Damaged sock | Help in English lists its 7 steps | 360px | PASS | 7 listed |
| 349 | 7 Online exchange | no horizontal overflow | 360px | PASS | overflow 0px |
| 350 | 7 Online exchange | guide buttons at least 40 px | 360px | PASS | ok |
| 351 | 7 Online exchange | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 352 | Till buttons (existing till UI, not changed) | 7 Online exchange: buttons at least 40 px | 360px | PASS | ok |
| 353 | 7 Online exchange | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 354 | 7 Online exchange | Help opens topic 7 for this screen | 360px | PASS | got "Pertukaran online" |
| 355 | 7 Online exchange | topic 7 lists its 6 steps | 360px | PASS | 6 listed |
| 356 | 7 Online exchange | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 357 | 7 Online exchange | help closes with its own Close button | 360px | PASS |  |
| 358 | 7 Online exchange | Help in English opens topic 7 | 360px | PASS | got "Online exchange" |
| 359 | 7 Online exchange | Help in English lists its 6 steps | 360px | PASS | 6 listed |
| 360 | 8 Sync list | Sync list sheet opens | 360px | PASS |  |
| 361 | 9 Hand over (outgoing) opens 9A | no horizontal overflow | 360px | PASS | overflow 0px |
| 362 | 9 Hand over (outgoing) opens 9A | guide buttons at least 40 px | 360px | PASS | ok |
| 363 | 9 Hand over (outgoing) opens 9A | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 364 | Till buttons (existing till UI, not changed) | 9 Hand over (outgoing) opens 9A: buttons at least 40 px | 360px | PASS | ok |
| 365 | 9 Hand over (outgoing) opens 9A | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 366 | 9 Hand over (outgoing) opens 9A | Help opens topic 9 for this screen | 360px | PASS | got "Serah shift (anda keluar)" |
| 367 | 9 Hand over (outgoing) opens 9A | topic 9 lists its 9 steps | 360px | PASS | 9 listed |
| 368 | 9 Hand over (outgoing) opens 9A | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 369 | 9 Hand over (outgoing) opens 9A | help closes with its own Close button | 360px | PASS |  |
| 370 | 9 Hand over (outgoing) opens 9A | Help in English opens topic 9 | 360px | PASS | got "Hand over (you are leaving)" |
| 371 | 9 Hand over (outgoing) opens 9A | Help in English lists its 9 steps | 360px | PASS | 9 listed |
| 372 | 9 Hand over pictures | topic 9 shows its 9 steps and pictures | 360px | PASS | 9 steps, 9 pictures loaded |
| 373 | 9 Handover (outgoing) | every DISPLAY box starts empty (4 boxes) | 360px | PASS | all blank |
| 374 | 9 Handover (outgoing) | each DISPLAY box shows a grey "target" hint | 360px | PASS | target 6 / target 6 / target 6 |
| 375 | 9 Handover (outgoing) | submit stays disabled while boxes are blank | 360px | PASS |  |
| 376 | 12 End of day | no horizontal overflow | 360px | PASS | overflow 0px |
| 377 | 12 End of day | guide buttons at least 40 px | 360px | PASS | ok |
| 378 | 12 End of day | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 379 | Till buttons (existing till UI, not changed) | 12 End of day: buttons at least 40 px | 360px | PASS | ok |
| 380 | 12 End of day | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 381 | 12 End of day | Help opens topic 12 for this screen | 360px | PASS | got "Tamat hari" |
| 382 | 12 End of day | topic 12 lists its 8 steps | 360px | PASS | 8 listed |
| 383 | 12 End of day | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 384 | 12 End of day | help closes with its own Close button | 360px | PASS |  |
| 385 | 12 End of day | Help in English opens topic 12 | 360px | PASS | got "End of day" |
| 386 | 12 End of day | Help in English lists its 8 steps | 360px | PASS | 8 listed |
| 387 | 11 End of day | every DISPLAY box starts empty (4 boxes) | 360px | PASS | all blank |
| 388 | 11 End of day | each DISPLAY box shows a grey "target" hint | 360px | PASS | target 6 / target 6 / target 6 |
| 389 | 11 End of day | submit stays disabled while boxes are blank | 360px | PASS |  |
| 390 | 12 Shift result (after end of day) | no horizontal overflow | 360px | PASS | overflow 0px |
| 391 | 12 Shift result (after end of day) | guide buttons at least 40 px | 360px | PASS | ok |
| 392 | 12 Shift result (after end of day) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 393 | Till buttons (existing till UI, not changed) | 12 Shift result (after end of day): buttons at least 40 px | 360px | PASS | ok |
| 394 | 12 Shift result (after end of day) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 395 | 12 Shift result (after end of day) | Help opens topic 12 for this screen | 360px | PASS | got "Tamat hari" |
| 396 | 12 Shift result (after end of day) | topic 12 lists its 8 steps | 360px | PASS | 8 listed |
| 397 | 12 Shift result (after end of day) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 398 | 12 Shift result (after end of day) | help closes with its own Close button | 360px | PASS |  |
| 399 | 12 Shift result (after end of day) | Help in English opens topic 12 | 360px | PASS | got "End of day" |
| 400 | 12 Shift result (after end of day) | Help in English lists its 8 steps | 360px | PASS | 8 listed |
| 401 | 1 Console and network | no console errors, failed requests or HTTP errors on the till | 360px | PASS | none |
| 402 | 2 Start shift (no shift open) | no horizontal overflow | 360px | PASS | overflow 0px |
| 403 | 2 Start shift (no shift open) | guide buttons at least 40 px | 360px | PASS | ok |
| 404 | 2 Start shift (no shift open) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 405 | Till buttons (existing till UI, not changed) | 2 Start shift (no shift open): buttons at least 40 px | 360px | PASS | ok |
| 406 | 2 Start shift (no shift open) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 407 | 2 Start shift (no shift open) | Help opens the topic list on Home | 360px | PASS |  |
| 408 | 2 Start shift (no shift open) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 409 | 2 Start shift (no shift open) | help closes with its own Close button | 360px | PASS |  |
| 410 | 2 Start shift (no shift open) | Help in English shows the topic list | 360px | PASS | Help |
| 411 | 2 Start shift screen | no horizontal overflow | 360px | PASS | overflow 0px |
| 412 | 2 Start shift screen | guide buttons at least 40 px | 360px | PASS | ok |
| 413 | 2 Start shift screen | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 414 | Till buttons (existing till UI, not changed) | 2 Start shift screen: buttons at least 40 px | 360px | PASS | ok |
| 415 | 2 Start shift screen | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 416 | 2 Start shift screen | Help opens topic 2 for this screen | 360px | PASS | got "Mula shift anda" |
| 417 | 2 Start shift screen | topic 2 lists its 4 steps | 360px | PASS | 4 listed |
| 418 | 2 Start shift screen | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 419 | 2 Start shift screen | help closes with its own Close button | 360px | PASS |  |
| 420 | 2 Start shift screen | Help in English opens topic 2 | 360px | PASS | got "Start your shift" |
| 421 | 2 Start shift screen | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 422 | 11 This is <name>'s shift | no horizontal overflow | 360px | PASS | overflow 0px |
| 423 | 11 This is <name>'s shift | guide buttons at least 40 px | 360px | PASS | ok |
| 424 | 11 This is <name>'s shift | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 425 | Till buttons (existing till UI, not changed) | 11 This is <name>'s shift: buttons at least 40 px | 360px | PASS | ok |
| 426 | 11 This is <name>'s shift | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 427 | 11 This is <name>'s shift | Help opens topic 11 for this screen | 360px | PASS | got ""Ini shift <nama>"" |
| 428 | 11 This is <name>'s shift | topic 11 lists its 4 steps | 360px | PASS | 4 listed |
| 429 | 11 This is <name>'s shift | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 430 | 11 This is <name>'s shift | help closes with its own Close button | 360px | PASS |  |
| 431 | 11 This is <name>'s shift | Help in English opens topic 11 | 360px | PASS | got ""This is <name>'s shift"" |
| 432 | 11 This is <name>'s shift | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 433 | Test mode (team only) | orange TEST MODE banner shows, as before | 360px | PASS |  |
| 434 | Test mode (team only): Home | no horizontal overflow | 360px | PASS | overflow 0px |
| 435 | Test mode (team only): Home | guide buttons at least 40 px | 360px | PASS | ok |
| 436 | Test mode (team only): Home | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 437 | Till buttons (existing till UI, not changed) | Test mode (team only): Home: buttons at least 40 px | 360px | PASS | ok |
| 438 | Test mode (team only): Home | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 58 |
| 439 | Test mode (team only): Home | Help opens the topic list on Home | 360px | PASS |  |
| 440 | Test mode (team only): Home | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 441 | Test mode (team only): Home | help closes with its own Close button | 360px | PASS |  |
| 442 | Test mode (team only): Home | Help in English shows the topic list | 360px | PASS | Help |
| 443 | Test mode (team only): Sell | no horizontal overflow | 360px | PASS | overflow 0px |
| 444 | Test mode (team only): Sell | guide buttons at least 40 px | 360px | PASS | ok |
| 445 | Test mode (team only): Sell | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 446 | Till buttons (existing till UI, not changed) | Test mode (team only): Sell: buttons at least 40 px | 360px | PASS | ok |
| 447 | Test mode (team only): Sell | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 60 |
| 448 | Test mode (team only): Sell | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 449 | Test mode (team only): Sell | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 450 | Test mode (team only): Sell | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 451 | Test mode (team only): Sell | help closes with its own Close button | 360px | PASS |  |
| 452 | Test mode (team only): Sell | Help in English opens topic 3 | 360px | PASS | got "Sell" |
| 453 | Test mode (team only): Sell | Help in English lists its 15 steps | 360px | PASS | 15 listed |
| 454 | 10 Take over (incoming, before sign-in) | no horizontal overflow | 360px | PASS | overflow 0px |
| 455 | 10 Take over (incoming, before sign-in) | guide buttons at least 40 px | 360px | PASS | ok |
| 456 | 10 Take over (incoming, before sign-in) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 457 | Till buttons (existing till UI, not changed) | 10 Take over (incoming, before sign-in): buttons at least 40 px | 360px | PASS | ok |
| 458 | 10 Take over (incoming, before sign-in) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 459 | 10 Take over (incoming, before sign-in) | Help opens topic 10 for this screen | 360px | PASS | got "Ambil alih shift (anda masuk)" |
| 460 | 10 Take over (incoming, before sign-in) | topic 10 lists its 7 steps | 360px | PASS | 7 listed |
| 461 | 10 Take over (incoming, before sign-in) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 462 | 10 Take over (incoming, before sign-in) | help closes with its own Close button | 360px | PASS |  |
| 463 | 10 Take over (incoming, before sign-in) | Help in English opens topic 10 | 360px | PASS | got "Take over (you are starting)" |
| 464 | 10 Take over (incoming, before sign-in) | Help in English lists its 7 steps | 360px | PASS | 7 listed |
| 465 | 10 Take over pictures | topic 10 shows its 7 steps and pictures | 360px | PASS | 7 steps, 7 pictures loaded |
| 466 | 10 Take over (incoming, signed in) | no horizontal overflow | 360px | PASS | overflow 0px |
| 467 | 10 Take over (incoming, signed in) | guide buttons at least 40 px | 360px | PASS | ok |
| 468 | 10 Take over (incoming, signed in) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 469 | Till buttons (existing till UI, not changed) | 10 Take over (incoming, signed in): buttons at least 40 px | 360px | PASS | ok |
| 470 | 10 Take over (incoming, signed in) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 471 | 10 Take over (incoming, signed in) | Help opens topic 10 for this screen | 360px | PASS | got "Ambil alih shift (anda masuk)" |
| 472 | 10 Take over (incoming, signed in) | topic 10 lists its 7 steps | 360px | PASS | 7 listed |
| 473 | 10 Take over (incoming, signed in) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 474 | 10 Take over (incoming, signed in) | help closes with its own Close button | 360px | PASS |  |
| 475 | 10 Take over (incoming, signed in) | Help in English opens topic 10 | 360px | PASS | got "Take over (you are starting)" |
| 476 | 10 Take over (incoming, signed in) | Help in English lists its 7 steps | 360px | PASS | 7 listed |
