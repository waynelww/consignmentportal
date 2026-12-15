# Central Market till guide: test results

Run 2026-12-15T08:40:20.113Z against http://localhost:3100. Viewports: 390px, 360px.
Result: 472 PASS, 0 FAIL.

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
| 15 | 1 Topics | topic list (BM) shows all 12 topics and no test-mode topic | 390px | PASS | 12/12 listed; test-mode topic shown: false |
| 16 | 1 Topics | topic list (EN) shows all 12 topics and no test-mode topic | 390px | PASS | 12/12 listed; test-mode topic shown: false |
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
| 29 | 1 Walkthrough | walkthrough card 1 shows "Log masuk" | 390px | PASS | got "Log masuk" |
| 30 | 1 Walkthrough | walkthrough card 2 shows "Mula shift" | 390px | PASS | got "Mula shift" |
| 31 | 1 Walkthrough | walkthrough card 3 shows "Jual" | 390px | PASS | got "Jual" |
| 32 | 1 Walkthrough | walkthrough card 4 shows "Serah shift" | 390px | PASS | got "Serah shift" |
| 33 | 1 Walkthrough | walkthrough card 5 shows "Tamat hari" | 390px | PASS | got "Tamat hari" |
| 34 | 1 Walkthrough | walkthrough: Next to the end, then Done closes it | 390px | PASS |  |
| 35 | 1 Walkthrough | walkthrough reopens from Help and Skip closes it | 390px | PASS |  |
| 36 | 1 First sign-in | walkthrough opens by itself on the first sign-in | 390px | PASS | got "Log masuk" |
| 37 | 1 First sign-in | Skip mid-way closes the walkthrough | 390px | PASS |  |
| 38 | 1 First sign-in | walkthrough does not come back after it was seen | 390px | PASS |  |
| 39 | 1 Console and network | no console errors, failed requests or HTTP errors on the sign-in flow | 390px | PASS | none |
| 40 | 2 Home (owner) | no horizontal overflow | 390px | PASS | overflow 0px |
| 41 | 2 Home (owner) | guide buttons at least 40 px | 390px | PASS | ok |
| 42 | 2 Home (owner) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 43 | Till buttons (existing till UI, not changed) | 2 Home (owner): buttons at least 40 px | 390px | PASS | ok |
| 44 | 2 Home (owner) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 45 | 2 Home (owner) | Help opens the topic list on Home | 390px | PASS |  |
| 46 | 2 Home (owner) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 47 | 2 Home (owner) | help closes with its own Close button | 390px | PASS |  |
| 48 | 2 Home (owner) | Help in English shows the topic list | 390px | PASS | Help |
| 49 | 2 Home (owner) | EN switch changes the guide text | 390px | PASS |  |
| 50 | 2 Home (owner) | BM switch changes the guide text back | 390px | PASS |  |
| 51 | 2 Home (owner) | language choice is remembered after reload | 390px | PASS |  |
| 52 | 3 Sell | no horizontal overflow | 390px | PASS | overflow 0px |
| 53 | 3 Sell | guide buttons at least 40 px | 390px | PASS | ok |
| 54 | 3 Sell | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 55 | Till buttons (existing till UI, not changed) | 3 Sell: buttons at least 40 px | 390px | PASS | ok |
| 56 | 3 Sell | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 12 |
| 57 | 3 Sell | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 58 | 3 Sell | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 59 | 3 Sell | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 60 | 3 Sell | help closes with its own Close button | 390px | PASS |  |
| 61 | 3 Sell | Help in English opens topic 3 | 390px | PASS | got "Sell" |
| 62 | 3 Sell | Help in English lists its 15 steps | 390px | PASS | 15 listed |
| 63 | 3 Cart | no horizontal overflow | 390px | PASS | overflow 0px |
| 64 | 3 Cart | guide buttons at least 40 px | 390px | PASS | ok |
| 65 | 3 Cart | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 66 | Till buttons (existing till UI, not changed) | 3 Cart: buttons at least 40 px | 390px | PASS | ok |
| 67 | 3 Cart | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 68 | 3 Cart | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 69 | 3 Cart | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 70 | 3 Cart | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 71 | 3 Cart | help closes with its own Close button | 390px | PASS |  |
| 72 | 3 Cart | Help in English opens topic 3 | 390px | PASS | got "Sell" |
| 73 | 3 Cart | Help in English lists its 15 steps | 390px | PASS | 15 listed |
| 74 | 3 Payment | payment sheet opens | 390px | PASS |  |
| 75 | 3 Payment | complete a cash sale (mock accepts) | 390px | PASS |  |
| 76 | 5 Refill | no horizontal overflow | 390px | PASS | overflow 0px |
| 77 | 5 Refill | guide buttons at least 40 px | 390px | PASS | ok |
| 78 | 5 Refill | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 79 | Till buttons (existing till UI, not changed) | 5 Refill: buttons at least 40 px | 390px | PASS | ok |
| 80 | 5 Refill | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 81 | 5 Refill | Help opens topic 5 for this screen | 390px | PASS | got "Isi semula display" |
| 82 | 5 Refill | topic 5 lists its 4 steps | 390px | PASS | 4 listed |
| 83 | 5 Refill | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 84 | 5 Refill | help closes with its own Close button | 390px | PASS |  |
| 85 | 5 Refill | Help in English opens topic 5 | 390px | PASS | got "Refill the display" |
| 86 | 5 Refill | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 87 | 4 Void | no horizontal overflow | 390px | PASS | overflow 0px |
| 88 | 4 Void | guide buttons at least 40 px | 390px | PASS | ok |
| 89 | 4 Void | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 90 | Till buttons (existing till UI, not changed) | 4 Void: buttons at least 40 px | 390px | PASS | ok |
| 91 | 4 Void | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 92 | 4 Void | Help opens topic 4 for this screen | 390px | PASS | got "Batalkan jualan (Void)" |
| 93 | 4 Void | topic 4 lists its 4 steps | 390px | PASS | 4 listed |
| 94 | 4 Void | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 95 | 4 Void | help closes with its own Close button | 390px | PASS |  |
| 96 | 4 Void | Help in English opens topic 4 | 390px | PASS | got "Void a sale" |
| 97 | 4 Void | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 98 | 6 Damaged sock | no horizontal overflow | 390px | PASS | overflow 0px |
| 99 | 6 Damaged sock | guide buttons at least 40 px | 390px | PASS | ok |
| 100 | 6 Damaged sock | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 101 | Till buttons (existing till UI, not changed) | 6 Damaged sock: buttons at least 40 px | 390px | PASS | ok |
| 102 | 6 Damaged sock | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 103 | 6 Damaged sock | Help opens topic 6 for this screen | 390px | PASS | got "Sock rosak" |
| 104 | 6 Damaged sock | topic 6 lists its 7 steps | 390px | PASS | 7 listed |
| 105 | 6 Damaged sock | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 106 | 6 Damaged sock | help closes with its own Close button | 390px | PASS |  |
| 107 | 6 Damaged sock | Help in English opens topic 6 | 390px | PASS | got "Damaged sock" |
| 108 | 6 Damaged sock | Help in English lists its 7 steps | 390px | PASS | 7 listed |
| 109 | 7 Online exchange | no horizontal overflow | 390px | PASS | overflow 0px |
| 110 | 7 Online exchange | guide buttons at least 40 px | 390px | PASS | ok |
| 111 | 7 Online exchange | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 112 | Till buttons (existing till UI, not changed) | 7 Online exchange: buttons at least 40 px | 390px | PASS | ok |
| 113 | 7 Online exchange | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 114 | 7 Online exchange | Help opens topic 7 for this screen | 390px | PASS | got "Pertukaran online" |
| 115 | 7 Online exchange | topic 7 lists its 6 steps | 390px | PASS | 6 listed |
| 116 | 7 Online exchange | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 117 | 7 Online exchange | help closes with its own Close button | 390px | PASS |  |
| 118 | 7 Online exchange | Help in English opens topic 7 | 390px | PASS | got "Online exchange" |
| 119 | 7 Online exchange | Help in English lists its 6 steps | 390px | PASS | 6 listed |
| 120 | 8 Sync list | Sync list sheet opens | 390px | PASS |  |
| 121 | 9 Hand over (outgoing) opens 9A | no horizontal overflow | 390px | PASS | overflow 0px |
| 122 | 9 Hand over (outgoing) opens 9A | guide buttons at least 40 px | 390px | PASS | ok |
| 123 | 9 Hand over (outgoing) opens 9A | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 124 | Till buttons (existing till UI, not changed) | 9 Hand over (outgoing) opens 9A: buttons at least 40 px | 390px | PASS | ok |
| 125 | 9 Hand over (outgoing) opens 9A | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 126 | 9 Hand over (outgoing) opens 9A | Help opens topic 9 for this screen | 390px | PASS | got "Serah shift (anda keluar)" |
| 127 | 9 Hand over (outgoing) opens 9A | topic 9 lists its 9 steps | 390px | PASS | 9 listed |
| 128 | 9 Hand over (outgoing) opens 9A | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 129 | 9 Hand over (outgoing) opens 9A | help closes with its own Close button | 390px | PASS |  |
| 130 | 9 Hand over (outgoing) opens 9A | Help in English opens topic 9 | 390px | PASS | got "Hand over (you are leaving)" |
| 131 | 9 Hand over (outgoing) opens 9A | Help in English lists its 9 steps | 390px | PASS | 9 listed |
| 132 | 9 Hand over pictures | topic 9 shows its 9 steps and pictures | 390px | PASS | 9 steps, 9 pictures loaded |
| 133 | 9 Handover (outgoing) | every DISPLAY box starts empty (4 boxes) | 390px | PASS | all blank |
| 134 | 9 Handover (outgoing) | each DISPLAY box shows a grey "target" hint | 390px | PASS | target 6 / target 6 / target 6 |
| 135 | 9 Handover (outgoing) | submit stays disabled while boxes are blank | 390px | PASS |  |
| 136 | 12 End of day | no horizontal overflow | 390px | PASS | overflow 0px |
| 137 | 12 End of day | guide buttons at least 40 px | 390px | PASS | ok |
| 138 | 12 End of day | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 139 | Till buttons (existing till UI, not changed) | 12 End of day: buttons at least 40 px | 390px | PASS | ok |
| 140 | 12 End of day | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 141 | 12 End of day | Help opens topic 12 for this screen | 390px | PASS | got "Tamat hari" |
| 142 | 12 End of day | topic 12 lists its 8 steps | 390px | PASS | 8 listed |
| 143 | 12 End of day | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 144 | 12 End of day | help closes with its own Close button | 390px | PASS |  |
| 145 | 12 End of day | Help in English opens topic 12 | 390px | PASS | got "End of day" |
| 146 | 12 End of day | Help in English lists its 8 steps | 390px | PASS | 8 listed |
| 147 | 11 End of day | every DISPLAY box starts empty (4 boxes) | 390px | PASS | all blank |
| 148 | 11 End of day | each DISPLAY box shows a grey "target" hint | 390px | PASS | target 6 / target 6 / target 6 |
| 149 | 11 End of day | submit stays disabled while boxes are blank | 390px | PASS |  |
| 150 | 12 Shift result (after end of day) | no horizontal overflow | 390px | PASS | overflow 0px |
| 151 | 12 Shift result (after end of day) | guide buttons at least 40 px | 390px | PASS | ok |
| 152 | 12 Shift result (after end of day) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 153 | Till buttons (existing till UI, not changed) | 12 Shift result (after end of day): buttons at least 40 px | 390px | PASS | ok |
| 154 | 12 Shift result (after end of day) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 155 | 12 Shift result (after end of day) | Help opens topic 12 for this screen | 390px | PASS | got "Tamat hari" |
| 156 | 12 Shift result (after end of day) | topic 12 lists its 8 steps | 390px | PASS | 8 listed |
| 157 | 12 Shift result (after end of day) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 158 | 12 Shift result (after end of day) | help closes with its own Close button | 390px | PASS |  |
| 159 | 12 Shift result (after end of day) | Help in English opens topic 12 | 390px | PASS | got "End of day" |
| 160 | 12 Shift result (after end of day) | Help in English lists its 8 steps | 390px | PASS | 8 listed |
| 161 | 1 Console and network | no console errors, failed requests or HTTP errors on the till | 390px | PASS | none |
| 162 | 2 Start shift (no shift open) | no horizontal overflow | 390px | PASS | overflow 0px |
| 163 | 2 Start shift (no shift open) | guide buttons at least 40 px | 390px | PASS | ok |
| 164 | 2 Start shift (no shift open) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 165 | Till buttons (existing till UI, not changed) | 2 Start shift (no shift open): buttons at least 40 px | 390px | PASS | ok |
| 166 | 2 Start shift (no shift open) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 167 | 2 Start shift (no shift open) | Help opens the topic list on Home | 390px | PASS |  |
| 168 | 2 Start shift (no shift open) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 169 | 2 Start shift (no shift open) | help closes with its own Close button | 390px | PASS |  |
| 170 | 2 Start shift (no shift open) | Help in English shows the topic list | 390px | PASS | Help |
| 171 | 2 Start shift screen | no horizontal overflow | 390px | PASS | overflow 0px |
| 172 | 2 Start shift screen | guide buttons at least 40 px | 390px | PASS | ok |
| 173 | 2 Start shift screen | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 174 | Till buttons (existing till UI, not changed) | 2 Start shift screen: buttons at least 40 px | 390px | PASS | ok |
| 175 | 2 Start shift screen | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 176 | 2 Start shift screen | Help opens topic 2 for this screen | 390px | PASS | got "Mula shift anda" |
| 177 | 2 Start shift screen | topic 2 lists its 4 steps | 390px | PASS | 4 listed |
| 178 | 2 Start shift screen | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 179 | 2 Start shift screen | help closes with its own Close button | 390px | PASS |  |
| 180 | 2 Start shift screen | Help in English opens topic 2 | 390px | PASS | got "Start your shift" |
| 181 | 2 Start shift screen | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 182 | 11 This is <name>'s shift | no horizontal overflow | 390px | PASS | overflow 0px |
| 183 | 11 This is <name>'s shift | guide buttons at least 40 px | 390px | PASS | ok |
| 184 | 11 This is <name>'s shift | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 185 | Till buttons (existing till UI, not changed) | 11 This is <name>'s shift: buttons at least 40 px | 390px | PASS | ok |
| 186 | 11 This is <name>'s shift | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 187 | 11 This is <name>'s shift | Help opens topic 11 for this screen | 390px | PASS | got ""Ini shift <nama>"" |
| 188 | 11 This is <name>'s shift | topic 11 lists its 4 steps | 390px | PASS | 4 listed |
| 189 | 11 This is <name>'s shift | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 190 | 11 This is <name>'s shift | help closes with its own Close button | 390px | PASS |  |
| 191 | 11 This is <name>'s shift | Help in English opens topic 11 | 390px | PASS | got ""This is <name>'s shift"" |
| 192 | 11 This is <name>'s shift | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 193 | Test mode (team only) | orange TEST MODE banner shows, as before | 390px | PASS |  |
| 194 | Test mode (team only): Home | no horizontal overflow | 390px | PASS | overflow 0px |
| 195 | Test mode (team only): Home | guide buttons at least 40 px | 390px | PASS | ok |
| 196 | Test mode (team only): Home | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 197 | Till buttons (existing till UI, not changed) | Test mode (team only): Home: buttons at least 40 px | 390px | PASS | ok |
| 198 | Test mode (team only): Home | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 58 |
| 199 | Test mode (team only): Home | Help opens the topic list on Home | 390px | PASS |  |
| 200 | Test mode (team only): Home | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 201 | Test mode (team only): Home | help closes with its own Close button | 390px | PASS |  |
| 202 | Test mode (team only): Home | Help in English shows the topic list | 390px | PASS | Help |
| 203 | Test mode (team only): Sell | no horizontal overflow | 390px | PASS | overflow 0px |
| 204 | Test mode (team only): Sell | guide buttons at least 40 px | 390px | PASS | ok |
| 205 | Test mode (team only): Sell | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 206 | Till buttons (existing till UI, not changed) | Test mode (team only): Sell: buttons at least 40 px | 390px | PASS | ok |
| 207 | Test mode (team only): Sell | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 60 |
| 208 | Test mode (team only): Sell | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 209 | Test mode (team only): Sell | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 210 | Test mode (team only): Sell | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 211 | Test mode (team only): Sell | help closes with its own Close button | 390px | PASS |  |
| 212 | Test mode (team only): Sell | Help in English opens topic 3 | 390px | PASS | got "Sell" |
| 213 | Test mode (team only): Sell | Help in English lists its 15 steps | 390px | PASS | 15 listed |
| 214 | 10 Take over (incoming, before sign-in) | no horizontal overflow | 390px | PASS | overflow 0px |
| 215 | 10 Take over (incoming, before sign-in) | guide buttons at least 40 px | 390px | PASS | ok |
| 216 | 10 Take over (incoming, before sign-in) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 217 | Till buttons (existing till UI, not changed) | 10 Take over (incoming, before sign-in): buttons at least 40 px | 390px | PASS | ok |
| 218 | 10 Take over (incoming, before sign-in) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 219 | 10 Take over (incoming, before sign-in) | Help opens topic 10 for this screen | 390px | PASS | got "Ambil alih shift (anda masuk)" |
| 220 | 10 Take over (incoming, before sign-in) | topic 10 lists its 7 steps | 390px | PASS | 7 listed |
| 221 | 10 Take over (incoming, before sign-in) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 222 | 10 Take over (incoming, before sign-in) | help closes with its own Close button | 390px | PASS |  |
| 223 | 10 Take over (incoming, before sign-in) | Help in English opens topic 10 | 390px | PASS | got "Take over (you are starting)" |
| 224 | 10 Take over (incoming, before sign-in) | Help in English lists its 7 steps | 390px | PASS | 7 listed |
| 225 | 10 Take over pictures | topic 10 shows its 7 steps and pictures | 390px | PASS | 7 steps, 7 pictures loaded |
| 226 | 10 Take over (incoming, signed in) | no horizontal overflow | 390px | PASS | overflow 0px |
| 227 | 10 Take over (incoming, signed in) | guide buttons at least 40 px | 390px | PASS | ok |
| 228 | 10 Take over (incoming, signed in) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 229 | Till buttons (existing till UI, not changed) | 10 Take over (incoming, signed in): buttons at least 40 px | 390px | PASS | ok |
| 230 | 10 Take over (incoming, signed in) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 231 | 10 Take over (incoming, signed in) | Help opens topic 10 for this screen | 390px | PASS | got "Ambil alih shift (anda masuk)" |
| 232 | 10 Take over (incoming, signed in) | topic 10 lists its 7 steps | 390px | PASS | 7 listed |
| 233 | 10 Take over (incoming, signed in) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 234 | 10 Take over (incoming, signed in) | help closes with its own Close button | 390px | PASS |  |
| 235 | 10 Take over (incoming, signed in) | Help in English opens topic 10 | 390px | PASS | got "Take over (you are starting)" |
| 236 | 10 Take over (incoming, signed in) | Help in English lists its 7 steps | 390px | PASS | 7 listed |
| 237 | 1 Sign-in screen | no horizontal overflow | 360px | PASS | overflow 0px |
| 238 | 1 Sign-in screen | guide buttons at least 40 px | 360px | PASS | ok |
| 239 | 1 Sign-in screen | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 240 | Till buttons (existing till UI, not changed) | 1 Sign-in screen: buttons at least 40 px | 360px | PASS | ok |
| 241 | 1 Sign-in screen | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 242 | 1 Sign-in screen | Help opens topic 1 for this screen | 360px | PASS | got "Log masuk dengan PIN anda" |
| 243 | 1 Sign-in screen | topic 1 lists its 4 steps | 360px | PASS | 4 listed |
| 244 | 1 Sign-in screen | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 245 | 1 Sign-in screen | help closes with its own Close button | 360px | PASS |  |
| 246 | 1 Sign-in screen | Help in English opens topic 1 | 360px | PASS | got "Sign in with your PIN" |
| 247 | 1 Sign-in screen | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 248 | 1 Sign-in screen | EN switch changes the guide text | 360px | PASS |  |
| 249 | 1 Sign-in screen | BM switch changes the guide text back | 360px | PASS |  |
| 250 | 1 Sign-in screen | language choice is remembered after reload | 360px | PASS |  |
| 251 | 1 Topics | topic list (BM) shows all 12 topics and no test-mode topic | 360px | PASS | 12/12 listed; test-mode topic shown: false |
| 252 | 1 Topics | topic list (EN) shows all 12 topics and no test-mode topic | 360px | PASS | 12/12 listed; test-mode topic shown: false |
| 253 | 1 Topics | open topic 1 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 254 | 1 Topics | open topic 2 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 255 | 1 Topics | open topic 3 (15 steps, pictures load) | 360px | PASS | 15 steps, 15/15 pictures |
| 256 | 1 Topics | open topic 4 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 257 | 1 Topics | open topic 5 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 258 | 1 Topics | open topic 6 (7 steps, pictures load) | 360px | PASS | 7 steps, 7/7 pictures |
| 259 | 1 Topics | open topic 7 (6 steps, pictures load) | 360px | PASS | 6 steps, 6/6 pictures |
| 260 | 1 Topics | open topic 8 (6 steps, pictures load) | 360px | PASS | 6 steps, 6/6 pictures |
| 261 | 1 Topics | open topic 9 (9 steps, pictures load) | 360px | PASS | 9 steps, 9/9 pictures |
| 262 | 1 Topics | open topic 10 (7 steps, pictures load) | 360px | PASS | 7 steps, 7/7 pictures |
| 263 | 1 Topics | open topic 11 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 264 | 1 Topics | open topic 12 (8 steps, pictures load) | 360px | PASS | 8 steps, 8/8 pictures |
| 265 | 1 Walkthrough | walkthrough card 1 shows "Log masuk" | 360px | PASS | got "Log masuk" |
| 266 | 1 Walkthrough | walkthrough card 2 shows "Mula shift" | 360px | PASS | got "Mula shift" |
| 267 | 1 Walkthrough | walkthrough card 3 shows "Jual" | 360px | PASS | got "Jual" |
| 268 | 1 Walkthrough | walkthrough card 4 shows "Serah shift" | 360px | PASS | got "Serah shift" |
| 269 | 1 Walkthrough | walkthrough card 5 shows "Tamat hari" | 360px | PASS | got "Tamat hari" |
| 270 | 1 Walkthrough | walkthrough: Next to the end, then Done closes it | 360px | PASS |  |
| 271 | 1 Walkthrough | walkthrough reopens from Help and Skip closes it | 360px | PASS |  |
| 272 | 1 First sign-in | walkthrough opens by itself on the first sign-in | 360px | PASS | got "Log masuk" |
| 273 | 1 First sign-in | Skip mid-way closes the walkthrough | 360px | PASS |  |
| 274 | 1 First sign-in | walkthrough does not come back after it was seen | 360px | PASS |  |
| 275 | 1 Console and network | no console errors, failed requests or HTTP errors on the sign-in flow | 360px | PASS | none |
| 276 | 2 Home (owner) | no horizontal overflow | 360px | PASS | overflow 0px |
| 277 | 2 Home (owner) | guide buttons at least 40 px | 360px | PASS | ok |
| 278 | 2 Home (owner) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 279 | Till buttons (existing till UI, not changed) | 2 Home (owner): buttons at least 40 px | 360px | PASS | ok |
| 280 | 2 Home (owner) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 281 | 2 Home (owner) | Help opens the topic list on Home | 360px | PASS |  |
| 282 | 2 Home (owner) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 283 | 2 Home (owner) | help closes with its own Close button | 360px | PASS |  |
| 284 | 2 Home (owner) | Help in English shows the topic list | 360px | PASS | Help |
| 285 | 2 Home (owner) | EN switch changes the guide text | 360px | PASS |  |
| 286 | 2 Home (owner) | BM switch changes the guide text back | 360px | PASS |  |
| 287 | 2 Home (owner) | language choice is remembered after reload | 360px | PASS |  |
| 288 | 3 Sell | no horizontal overflow | 360px | PASS | overflow 0px |
| 289 | 3 Sell | guide buttons at least 40 px | 360px | PASS | ok |
| 290 | 3 Sell | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 291 | Till buttons (existing till UI, not changed) | 3 Sell: buttons at least 40 px | 360px | PASS | ok |
| 292 | 3 Sell | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 12 |
| 293 | 3 Sell | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 294 | 3 Sell | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 295 | 3 Sell | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 296 | 3 Sell | help closes with its own Close button | 360px | PASS |  |
| 297 | 3 Sell | Help in English opens topic 3 | 360px | PASS | got "Sell" |
| 298 | 3 Sell | Help in English lists its 15 steps | 360px | PASS | 15 listed |
| 299 | 3 Cart | no horizontal overflow | 360px | PASS | overflow 0px |
| 300 | 3 Cart | guide buttons at least 40 px | 360px | PASS | ok |
| 301 | 3 Cart | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 302 | Till buttons (existing till UI, not changed) | 3 Cart: buttons at least 40 px | 360px | PASS | ok |
| 303 | 3 Cart | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 304 | 3 Cart | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 305 | 3 Cart | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 306 | 3 Cart | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 307 | 3 Cart | help closes with its own Close button | 360px | PASS |  |
| 308 | 3 Cart | Help in English opens topic 3 | 360px | PASS | got "Sell" |
| 309 | 3 Cart | Help in English lists its 15 steps | 360px | PASS | 15 listed |
| 310 | 3 Payment | payment sheet opens | 360px | PASS |  |
| 311 | 3 Payment | complete a cash sale (mock accepts) | 360px | PASS |  |
| 312 | 5 Refill | no horizontal overflow | 360px | PASS | overflow 0px |
| 313 | 5 Refill | guide buttons at least 40 px | 360px | PASS | ok |
| 314 | 5 Refill | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 315 | Till buttons (existing till UI, not changed) | 5 Refill: buttons at least 40 px | 360px | PASS | ok |
| 316 | 5 Refill | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 317 | 5 Refill | Help opens topic 5 for this screen | 360px | PASS | got "Isi semula display" |
| 318 | 5 Refill | topic 5 lists its 4 steps | 360px | PASS | 4 listed |
| 319 | 5 Refill | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 320 | 5 Refill | help closes with its own Close button | 360px | PASS |  |
| 321 | 5 Refill | Help in English opens topic 5 | 360px | PASS | got "Refill the display" |
| 322 | 5 Refill | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 323 | 4 Void | no horizontal overflow | 360px | PASS | overflow 0px |
| 324 | 4 Void | guide buttons at least 40 px | 360px | PASS | ok |
| 325 | 4 Void | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 326 | Till buttons (existing till UI, not changed) | 4 Void: buttons at least 40 px | 360px | PASS | ok |
| 327 | 4 Void | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 328 | 4 Void | Help opens topic 4 for this screen | 360px | PASS | got "Batalkan jualan (Void)" |
| 329 | 4 Void | topic 4 lists its 4 steps | 360px | PASS | 4 listed |
| 330 | 4 Void | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 331 | 4 Void | help closes with its own Close button | 360px | PASS |  |
| 332 | 4 Void | Help in English opens topic 4 | 360px | PASS | got "Void a sale" |
| 333 | 4 Void | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 334 | 6 Damaged sock | no horizontal overflow | 360px | PASS | overflow 0px |
| 335 | 6 Damaged sock | guide buttons at least 40 px | 360px | PASS | ok |
| 336 | 6 Damaged sock | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 337 | Till buttons (existing till UI, not changed) | 6 Damaged sock: buttons at least 40 px | 360px | PASS | ok |
| 338 | 6 Damaged sock | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 339 | 6 Damaged sock | Help opens topic 6 for this screen | 360px | PASS | got "Sock rosak" |
| 340 | 6 Damaged sock | topic 6 lists its 7 steps | 360px | PASS | 7 listed |
| 341 | 6 Damaged sock | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 342 | 6 Damaged sock | help closes with its own Close button | 360px | PASS |  |
| 343 | 6 Damaged sock | Help in English opens topic 6 | 360px | PASS | got "Damaged sock" |
| 344 | 6 Damaged sock | Help in English lists its 7 steps | 360px | PASS | 7 listed |
| 345 | 7 Online exchange | no horizontal overflow | 360px | PASS | overflow 0px |
| 346 | 7 Online exchange | guide buttons at least 40 px | 360px | PASS | ok |
| 347 | 7 Online exchange | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 348 | Till buttons (existing till UI, not changed) | 7 Online exchange: buttons at least 40 px | 360px | PASS | ok |
| 349 | 7 Online exchange | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 350 | 7 Online exchange | Help opens topic 7 for this screen | 360px | PASS | got "Pertukaran online" |
| 351 | 7 Online exchange | topic 7 lists its 6 steps | 360px | PASS | 6 listed |
| 352 | 7 Online exchange | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 353 | 7 Online exchange | help closes with its own Close button | 360px | PASS |  |
| 354 | 7 Online exchange | Help in English opens topic 7 | 360px | PASS | got "Online exchange" |
| 355 | 7 Online exchange | Help in English lists its 6 steps | 360px | PASS | 6 listed |
| 356 | 8 Sync list | Sync list sheet opens | 360px | PASS |  |
| 357 | 9 Hand over (outgoing) opens 9A | no horizontal overflow | 360px | PASS | overflow 0px |
| 358 | 9 Hand over (outgoing) opens 9A | guide buttons at least 40 px | 360px | PASS | ok |
| 359 | 9 Hand over (outgoing) opens 9A | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 360 | Till buttons (existing till UI, not changed) | 9 Hand over (outgoing) opens 9A: buttons at least 40 px | 360px | PASS | ok |
| 361 | 9 Hand over (outgoing) opens 9A | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 362 | 9 Hand over (outgoing) opens 9A | Help opens topic 9 for this screen | 360px | PASS | got "Serah shift (anda keluar)" |
| 363 | 9 Hand over (outgoing) opens 9A | topic 9 lists its 9 steps | 360px | PASS | 9 listed |
| 364 | 9 Hand over (outgoing) opens 9A | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 365 | 9 Hand over (outgoing) opens 9A | help closes with its own Close button | 360px | PASS |  |
| 366 | 9 Hand over (outgoing) opens 9A | Help in English opens topic 9 | 360px | PASS | got "Hand over (you are leaving)" |
| 367 | 9 Hand over (outgoing) opens 9A | Help in English lists its 9 steps | 360px | PASS | 9 listed |
| 368 | 9 Hand over pictures | topic 9 shows its 9 steps and pictures | 360px | PASS | 9 steps, 9 pictures loaded |
| 369 | 9 Handover (outgoing) | every DISPLAY box starts empty (4 boxes) | 360px | PASS | all blank |
| 370 | 9 Handover (outgoing) | each DISPLAY box shows a grey "target" hint | 360px | PASS | target 6 / target 6 / target 6 |
| 371 | 9 Handover (outgoing) | submit stays disabled while boxes are blank | 360px | PASS |  |
| 372 | 12 End of day | no horizontal overflow | 360px | PASS | overflow 0px |
| 373 | 12 End of day | guide buttons at least 40 px | 360px | PASS | ok |
| 374 | 12 End of day | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 375 | Till buttons (existing till UI, not changed) | 12 End of day: buttons at least 40 px | 360px | PASS | ok |
| 376 | 12 End of day | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 377 | 12 End of day | Help opens topic 12 for this screen | 360px | PASS | got "Tamat hari" |
| 378 | 12 End of day | topic 12 lists its 8 steps | 360px | PASS | 8 listed |
| 379 | 12 End of day | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 380 | 12 End of day | help closes with its own Close button | 360px | PASS |  |
| 381 | 12 End of day | Help in English opens topic 12 | 360px | PASS | got "End of day" |
| 382 | 12 End of day | Help in English lists its 8 steps | 360px | PASS | 8 listed |
| 383 | 11 End of day | every DISPLAY box starts empty (4 boxes) | 360px | PASS | all blank |
| 384 | 11 End of day | each DISPLAY box shows a grey "target" hint | 360px | PASS | target 6 / target 6 / target 6 |
| 385 | 11 End of day | submit stays disabled while boxes are blank | 360px | PASS |  |
| 386 | 12 Shift result (after end of day) | no horizontal overflow | 360px | PASS | overflow 0px |
| 387 | 12 Shift result (after end of day) | guide buttons at least 40 px | 360px | PASS | ok |
| 388 | 12 Shift result (after end of day) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 389 | Till buttons (existing till UI, not changed) | 12 Shift result (after end of day): buttons at least 40 px | 360px | PASS | ok |
| 390 | 12 Shift result (after end of day) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 391 | 12 Shift result (after end of day) | Help opens topic 12 for this screen | 360px | PASS | got "Tamat hari" |
| 392 | 12 Shift result (after end of day) | topic 12 lists its 8 steps | 360px | PASS | 8 listed |
| 393 | 12 Shift result (after end of day) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 394 | 12 Shift result (after end of day) | help closes with its own Close button | 360px | PASS |  |
| 395 | 12 Shift result (after end of day) | Help in English opens topic 12 | 360px | PASS | got "End of day" |
| 396 | 12 Shift result (after end of day) | Help in English lists its 8 steps | 360px | PASS | 8 listed |
| 397 | 1 Console and network | no console errors, failed requests or HTTP errors on the till | 360px | PASS | none |
| 398 | 2 Start shift (no shift open) | no horizontal overflow | 360px | PASS | overflow 0px |
| 399 | 2 Start shift (no shift open) | guide buttons at least 40 px | 360px | PASS | ok |
| 400 | 2 Start shift (no shift open) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 401 | Till buttons (existing till UI, not changed) | 2 Start shift (no shift open): buttons at least 40 px | 360px | PASS | ok |
| 402 | 2 Start shift (no shift open) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 403 | 2 Start shift (no shift open) | Help opens the topic list on Home | 360px | PASS |  |
| 404 | 2 Start shift (no shift open) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 405 | 2 Start shift (no shift open) | help closes with its own Close button | 360px | PASS |  |
| 406 | 2 Start shift (no shift open) | Help in English shows the topic list | 360px | PASS | Help |
| 407 | 2 Start shift screen | no horizontal overflow | 360px | PASS | overflow 0px |
| 408 | 2 Start shift screen | guide buttons at least 40 px | 360px | PASS | ok |
| 409 | 2 Start shift screen | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 410 | Till buttons (existing till UI, not changed) | 2 Start shift screen: buttons at least 40 px | 360px | PASS | ok |
| 411 | 2 Start shift screen | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 412 | 2 Start shift screen | Help opens topic 2 for this screen | 360px | PASS | got "Mula shift anda" |
| 413 | 2 Start shift screen | topic 2 lists its 4 steps | 360px | PASS | 4 listed |
| 414 | 2 Start shift screen | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 415 | 2 Start shift screen | help closes with its own Close button | 360px | PASS |  |
| 416 | 2 Start shift screen | Help in English opens topic 2 | 360px | PASS | got "Start your shift" |
| 417 | 2 Start shift screen | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 418 | 11 This is <name>'s shift | no horizontal overflow | 360px | PASS | overflow 0px |
| 419 | 11 This is <name>'s shift | guide buttons at least 40 px | 360px | PASS | ok |
| 420 | 11 This is <name>'s shift | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 421 | Till buttons (existing till UI, not changed) | 11 This is <name>'s shift: buttons at least 40 px | 360px | PASS | ok |
| 422 | 11 This is <name>'s shift | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 423 | 11 This is <name>'s shift | Help opens topic 11 for this screen | 360px | PASS | got ""Ini shift <nama>"" |
| 424 | 11 This is <name>'s shift | topic 11 lists its 4 steps | 360px | PASS | 4 listed |
| 425 | 11 This is <name>'s shift | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 426 | 11 This is <name>'s shift | help closes with its own Close button | 360px | PASS |  |
| 427 | 11 This is <name>'s shift | Help in English opens topic 11 | 360px | PASS | got ""This is <name>'s shift"" |
| 428 | 11 This is <name>'s shift | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 429 | Test mode (team only) | orange TEST MODE banner shows, as before | 360px | PASS |  |
| 430 | Test mode (team only): Home | no horizontal overflow | 360px | PASS | overflow 0px |
| 431 | Test mode (team only): Home | guide buttons at least 40 px | 360px | PASS | ok |
| 432 | Test mode (team only): Home | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 433 | Till buttons (existing till UI, not changed) | Test mode (team only): Home: buttons at least 40 px | 360px | PASS | ok |
| 434 | Test mode (team only): Home | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 58 |
| 435 | Test mode (team only): Home | Help opens the topic list on Home | 360px | PASS |  |
| 436 | Test mode (team only): Home | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 437 | Test mode (team only): Home | help closes with its own Close button | 360px | PASS |  |
| 438 | Test mode (team only): Home | Help in English shows the topic list | 360px | PASS | Help |
| 439 | Test mode (team only): Sell | no horizontal overflow | 360px | PASS | overflow 0px |
| 440 | Test mode (team only): Sell | guide buttons at least 40 px | 360px | PASS | ok |
| 441 | Test mode (team only): Sell | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 442 | Till buttons (existing till UI, not changed) | Test mode (team only): Sell: buttons at least 40 px | 360px | PASS | ok |
| 443 | Test mode (team only): Sell | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 60 |
| 444 | Test mode (team only): Sell | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 445 | Test mode (team only): Sell | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 446 | Test mode (team only): Sell | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 447 | Test mode (team only): Sell | help closes with its own Close button | 360px | PASS |  |
| 448 | Test mode (team only): Sell | Help in English opens topic 3 | 360px | PASS | got "Sell" |
| 449 | Test mode (team only): Sell | Help in English lists its 15 steps | 360px | PASS | 15 listed |
| 450 | 10 Take over (incoming, before sign-in) | no horizontal overflow | 360px | PASS | overflow 0px |
| 451 | 10 Take over (incoming, before sign-in) | guide buttons at least 40 px | 360px | PASS | ok |
| 452 | 10 Take over (incoming, before sign-in) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 453 | Till buttons (existing till UI, not changed) | 10 Take over (incoming, before sign-in): buttons at least 40 px | 360px | PASS | ok |
| 454 | 10 Take over (incoming, before sign-in) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 455 | 10 Take over (incoming, before sign-in) | Help opens topic 10 for this screen | 360px | PASS | got "Ambil alih shift (anda masuk)" |
| 456 | 10 Take over (incoming, before sign-in) | topic 10 lists its 7 steps | 360px | PASS | 7 listed |
| 457 | 10 Take over (incoming, before sign-in) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 458 | 10 Take over (incoming, before sign-in) | help closes with its own Close button | 360px | PASS |  |
| 459 | 10 Take over (incoming, before sign-in) | Help in English opens topic 10 | 360px | PASS | got "Take over (you are starting)" |
| 460 | 10 Take over (incoming, before sign-in) | Help in English lists its 7 steps | 360px | PASS | 7 listed |
| 461 | 10 Take over pictures | topic 10 shows its 7 steps and pictures | 360px | PASS | 7 steps, 7 pictures loaded |
| 462 | 10 Take over (incoming, signed in) | no horizontal overflow | 360px | PASS | overflow 0px |
| 463 | 10 Take over (incoming, signed in) | guide buttons at least 40 px | 360px | PASS | ok |
| 464 | 10 Take over (incoming, signed in) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 465 | Till buttons (existing till UI, not changed) | 10 Take over (incoming, signed in): buttons at least 40 px | 360px | PASS | ok |
| 466 | 10 Take over (incoming, signed in) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 467 | 10 Take over (incoming, signed in) | Help opens topic 10 for this screen | 360px | PASS | got "Ambil alih shift (anda masuk)" |
| 468 | 10 Take over (incoming, signed in) | topic 10 lists its 7 steps | 360px | PASS | 7 listed |
| 469 | 10 Take over (incoming, signed in) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 470 | 10 Take over (incoming, signed in) | help closes with its own Close button | 360px | PASS |  |
| 471 | 10 Take over (incoming, signed in) | Help in English opens topic 10 | 360px | PASS | got "Take over (you are starting)" |
| 472 | 10 Take over (incoming, signed in) | Help in English lists its 7 steps | 360px | PASS | 7 listed |
