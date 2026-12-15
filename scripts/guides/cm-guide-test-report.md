# Central Market till guide: test results

Run 2026-12-15T08:29:06.458Z against http://localhost:3100. Viewports: 390px, 360px.
Result: 444 PASS, 0 FAIL.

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
| 15 | 1 Topics | topic list (BM) shows all 11 topics and no test-mode topic | 390px | PASS | 11/11 listed; test-mode topic shown: false |
| 16 | 1 Topics | topic list (EN) shows all 11 topics and no test-mode topic | 390px | PASS | 11/11 listed; test-mode topic shown: false |
| 17 | 1 Topics | open topic 1 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 18 | 1 Topics | open topic 2 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 19 | 1 Topics | open topic 3 (15 steps, pictures load) | 390px | PASS | 15 steps, 15/15 pictures |
| 20 | 1 Topics | open topic 4 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 21 | 1 Topics | open topic 5 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 22 | 1 Topics | open topic 6 (7 steps, pictures load) | 390px | PASS | 7 steps, 7/7 pictures |
| 23 | 1 Topics | open topic 7 (6 steps, pictures load) | 390px | PASS | 6 steps, 6/6 pictures |
| 24 | 1 Topics | open topic 8 (6 steps, pictures load) | 390px | PASS | 6 steps, 6/6 pictures |
| 25 | 1 Topics | open topic 9 (16 steps, pictures load) | 390px | PASS | 16 steps, 16/16 pictures |
| 26 | 1 Topics | open topic 10 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 27 | 1 Topics | open topic 11 (8 steps, pictures load) | 390px | PASS | 8 steps, 8/8 pictures |
| 28 | 1 Walkthrough | walkthrough card 1 shows "Log masuk" | 390px | PASS | got "Log masuk" |
| 29 | 1 Walkthrough | walkthrough card 2 shows "Mula shift" | 390px | PASS | got "Mula shift" |
| 30 | 1 Walkthrough | walkthrough card 3 shows "Jual" | 390px | PASS | got "Jual" |
| 31 | 1 Walkthrough | walkthrough card 4 shows "Serah shift" | 390px | PASS | got "Serah shift" |
| 32 | 1 Walkthrough | walkthrough card 5 shows "Tamat hari" | 390px | PASS | got "Tamat hari" |
| 33 | 1 Walkthrough | walkthrough: Next to the end, then Done closes it | 390px | PASS |  |
| 34 | 1 Walkthrough | walkthrough reopens from Help and Skip closes it | 390px | PASS |  |
| 35 | 1 First sign-in | walkthrough opens by itself on the first sign-in | 390px | PASS | got "Log masuk" |
| 36 | 1 First sign-in | Skip mid-way closes the walkthrough | 390px | PASS |  |
| 37 | 1 First sign-in | walkthrough does not come back after it was seen | 390px | PASS |  |
| 38 | 1 Console and network | no console errors, failed requests or HTTP errors on the sign-in flow | 390px | PASS | none |
| 39 | 2 Home (owner) | no horizontal overflow | 390px | PASS | overflow 0px |
| 40 | 2 Home (owner) | guide buttons at least 40 px | 390px | PASS | ok |
| 41 | 2 Home (owner) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 42 | Till buttons (existing till UI, not changed) | 2 Home (owner): buttons at least 40 px | 390px | PASS | ok |
| 43 | 2 Home (owner) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 44 | 2 Home (owner) | Help opens the topic list on Home | 390px | PASS |  |
| 45 | 2 Home (owner) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 46 | 2 Home (owner) | help closes with its own Close button | 390px | PASS |  |
| 47 | 2 Home (owner) | Help in English shows the topic list | 390px | PASS | Help |
| 48 | 2 Home (owner) | EN switch changes the guide text | 390px | PASS |  |
| 49 | 2 Home (owner) | BM switch changes the guide text back | 390px | PASS |  |
| 50 | 2 Home (owner) | language choice is remembered after reload | 390px | PASS |  |
| 51 | 3 Sell | no horizontal overflow | 390px | PASS | overflow 0px |
| 52 | 3 Sell | guide buttons at least 40 px | 390px | PASS | ok |
| 53 | 3 Sell | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 54 | Till buttons (existing till UI, not changed) | 3 Sell: buttons at least 40 px | 390px | PASS | ok |
| 55 | 3 Sell | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 12 |
| 56 | 3 Sell | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 57 | 3 Sell | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 58 | 3 Sell | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 59 | 3 Sell | help closes with its own Close button | 390px | PASS |  |
| 60 | 3 Sell | Help in English opens topic 3 | 390px | PASS | got "Sell" |
| 61 | 3 Sell | Help in English lists its 15 steps | 390px | PASS | 15 listed |
| 62 | 3 Cart | no horizontal overflow | 390px | PASS | overflow 0px |
| 63 | 3 Cart | guide buttons at least 40 px | 390px | PASS | ok |
| 64 | 3 Cart | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 65 | Till buttons (existing till UI, not changed) | 3 Cart: buttons at least 40 px | 390px | PASS | ok |
| 66 | 3 Cart | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 67 | 3 Cart | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 68 | 3 Cart | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 69 | 3 Cart | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 70 | 3 Cart | help closes with its own Close button | 390px | PASS |  |
| 71 | 3 Cart | Help in English opens topic 3 | 390px | PASS | got "Sell" |
| 72 | 3 Cart | Help in English lists its 15 steps | 390px | PASS | 15 listed |
| 73 | 3 Payment | payment sheet opens | 390px | PASS |  |
| 74 | 3 Payment | complete a cash sale (mock accepts) | 390px | PASS |  |
| 75 | 5 Refill | no horizontal overflow | 390px | PASS | overflow 0px |
| 76 | 5 Refill | guide buttons at least 40 px | 390px | PASS | ok |
| 77 | 5 Refill | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 78 | Till buttons (existing till UI, not changed) | 5 Refill: buttons at least 40 px | 390px | PASS | ok |
| 79 | 5 Refill | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 80 | 5 Refill | Help opens topic 5 for this screen | 390px | PASS | got "Isi semula display" |
| 81 | 5 Refill | topic 5 lists its 4 steps | 390px | PASS | 4 listed |
| 82 | 5 Refill | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 83 | 5 Refill | help closes with its own Close button | 390px | PASS |  |
| 84 | 5 Refill | Help in English opens topic 5 | 390px | PASS | got "Refill the display" |
| 85 | 5 Refill | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 86 | 4 Void | no horizontal overflow | 390px | PASS | overflow 0px |
| 87 | 4 Void | guide buttons at least 40 px | 390px | PASS | ok |
| 88 | 4 Void | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 89 | Till buttons (existing till UI, not changed) | 4 Void: buttons at least 40 px | 390px | PASS | ok |
| 90 | 4 Void | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 91 | 4 Void | Help opens topic 4 for this screen | 390px | PASS | got "Batalkan jualan (Void)" |
| 92 | 4 Void | topic 4 lists its 4 steps | 390px | PASS | 4 listed |
| 93 | 4 Void | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 94 | 4 Void | help closes with its own Close button | 390px | PASS |  |
| 95 | 4 Void | Help in English opens topic 4 | 390px | PASS | got "Void a sale" |
| 96 | 4 Void | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 97 | 6 Damaged sock | no horizontal overflow | 390px | PASS | overflow 0px |
| 98 | 6 Damaged sock | guide buttons at least 40 px | 390px | PASS | ok |
| 99 | 6 Damaged sock | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 100 | Till buttons (existing till UI, not changed) | 6 Damaged sock: buttons at least 40 px | 390px | PASS | ok |
| 101 | 6 Damaged sock | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 102 | 6 Damaged sock | Help opens topic 6 for this screen | 390px | PASS | got "Sock rosak" |
| 103 | 6 Damaged sock | topic 6 lists its 7 steps | 390px | PASS | 7 listed |
| 104 | 6 Damaged sock | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 105 | 6 Damaged sock | help closes with its own Close button | 390px | PASS |  |
| 106 | 6 Damaged sock | Help in English opens topic 6 | 390px | PASS | got "Damaged sock" |
| 107 | 6 Damaged sock | Help in English lists its 7 steps | 390px | PASS | 7 listed |
| 108 | 7 Online exchange | no horizontal overflow | 390px | PASS | overflow 0px |
| 109 | 7 Online exchange | guide buttons at least 40 px | 390px | PASS | ok |
| 110 | 7 Online exchange | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 111 | Till buttons (existing till UI, not changed) | 7 Online exchange: buttons at least 40 px | 390px | PASS | ok |
| 112 | 7 Online exchange | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 113 | 7 Online exchange | Help opens topic 7 for this screen | 390px | PASS | got "Pertukaran online" |
| 114 | 7 Online exchange | topic 7 lists its 6 steps | 390px | PASS | 6 listed |
| 115 | 7 Online exchange | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 116 | 7 Online exchange | help closes with its own Close button | 390px | PASS |  |
| 117 | 7 Online exchange | Help in English opens topic 7 | 390px | PASS | got "Online exchange" |
| 118 | 7 Online exchange | Help in English lists its 6 steps | 390px | PASS | 6 listed |
| 119 | 8 Sync list | Sync list sheet opens | 390px | PASS |  |
| 120 | 9 Handover (outgoing) | no horizontal overflow | 390px | PASS | overflow 0px |
| 121 | 9 Handover (outgoing) | guide buttons at least 40 px | 390px | PASS | ok |
| 122 | 9 Handover (outgoing) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 123 | Till buttons (existing till UI, not changed) | 9 Handover (outgoing): buttons at least 40 px | 390px | PASS | ok |
| 124 | 9 Handover (outgoing) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 125 | 9 Handover (outgoing) | Help opens topic 9 for this screen | 390px | PASS | got "Serah shift kepada PT seterusnya" |
| 126 | 9 Handover (outgoing) | topic 9 lists its 16 steps | 390px | PASS | 16 listed |
| 127 | 9 Handover (outgoing) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 128 | 9 Handover (outgoing) | help closes with its own Close button | 390px | PASS |  |
| 129 | 9 Handover (outgoing) | Help in English opens topic 9 | 390px | PASS | got "Hand over to the next PT" |
| 130 | 9 Handover (outgoing) | Help in English lists its 16 steps | 390px | PASS | 16 listed |
| 131 | 9 Handover (outgoing) | every DISPLAY box starts empty (4 boxes) | 390px | PASS | all blank |
| 132 | 9 Handover (outgoing) | each DISPLAY box shows a grey "target" hint | 390px | PASS | target 6 / target 6 / target 6 |
| 133 | 9 Handover (outgoing) | submit stays disabled while boxes are blank | 390px | PASS |  |
| 134 | 11 End of day | no horizontal overflow | 390px | PASS | overflow 0px |
| 135 | 11 End of day | guide buttons at least 40 px | 390px | PASS | ok |
| 136 | 11 End of day | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 137 | Till buttons (existing till UI, not changed) | 11 End of day: buttons at least 40 px | 390px | PASS | ok |
| 138 | 11 End of day | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 139 | 11 End of day | Help opens topic 11 for this screen | 390px | PASS | got "Tamat hari" |
| 140 | 11 End of day | topic 11 lists its 8 steps | 390px | PASS | 8 listed |
| 141 | 11 End of day | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 142 | 11 End of day | help closes with its own Close button | 390px | PASS |  |
| 143 | 11 End of day | Help in English opens topic 11 | 390px | PASS | got "End of day" |
| 144 | 11 End of day | Help in English lists its 8 steps | 390px | PASS | 8 listed |
| 145 | 11 End of day | every DISPLAY box starts empty (4 boxes) | 390px | PASS | all blank |
| 146 | 11 End of day | each DISPLAY box shows a grey "target" hint | 390px | PASS | target 6 / target 6 / target 6 |
| 147 | 11 End of day | submit stays disabled while boxes are blank | 390px | PASS |  |
| 148 | 11 Shift result (after end of day) | no horizontal overflow | 390px | PASS | overflow 0px |
| 149 | 11 Shift result (after end of day) | guide buttons at least 40 px | 390px | PASS | ok |
| 150 | 11 Shift result (after end of day) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 151 | Till buttons (existing till UI, not changed) | 11 Shift result (after end of day): buttons at least 40 px | 390px | PASS | ok |
| 152 | 11 Shift result (after end of day) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 153 | 11 Shift result (after end of day) | Help opens topic 11 for this screen | 390px | PASS | got "Tamat hari" |
| 154 | 11 Shift result (after end of day) | topic 11 lists its 8 steps | 390px | PASS | 8 listed |
| 155 | 11 Shift result (after end of day) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 156 | 11 Shift result (after end of day) | help closes with its own Close button | 390px | PASS |  |
| 157 | 11 Shift result (after end of day) | Help in English opens topic 11 | 390px | PASS | got "End of day" |
| 158 | 11 Shift result (after end of day) | Help in English lists its 8 steps | 390px | PASS | 8 listed |
| 159 | 1 Console and network | no console errors, failed requests or HTTP errors on the till | 390px | PASS | none |
| 160 | 2 Start shift (no shift open) | no horizontal overflow | 390px | PASS | overflow 0px |
| 161 | 2 Start shift (no shift open) | guide buttons at least 40 px | 390px | PASS | ok |
| 162 | 2 Start shift (no shift open) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 163 | Till buttons (existing till UI, not changed) | 2 Start shift (no shift open): buttons at least 40 px | 390px | PASS | ok |
| 164 | 2 Start shift (no shift open) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 165 | 2 Start shift (no shift open) | Help opens the topic list on Home | 390px | PASS |  |
| 166 | 2 Start shift (no shift open) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 167 | 2 Start shift (no shift open) | help closes with its own Close button | 390px | PASS |  |
| 168 | 2 Start shift (no shift open) | Help in English shows the topic list | 390px | PASS | Help |
| 169 | 2 Start shift screen | no horizontal overflow | 390px | PASS | overflow 0px |
| 170 | 2 Start shift screen | guide buttons at least 40 px | 390px | PASS | ok |
| 171 | 2 Start shift screen | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 172 | Till buttons (existing till UI, not changed) | 2 Start shift screen: buttons at least 40 px | 390px | PASS | ok |
| 173 | 2 Start shift screen | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 174 | 2 Start shift screen | Help opens topic 2 for this screen | 390px | PASS | got "Mula shift anda" |
| 175 | 2 Start shift screen | topic 2 lists its 4 steps | 390px | PASS | 4 listed |
| 176 | 2 Start shift screen | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 177 | 2 Start shift screen | help closes with its own Close button | 390px | PASS |  |
| 178 | 2 Start shift screen | Help in English opens topic 2 | 390px | PASS | got "Start your shift" |
| 179 | 2 Start shift screen | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 180 | 10 This is <name>'s shift | no horizontal overflow | 390px | PASS | overflow 0px |
| 181 | 10 This is <name>'s shift | guide buttons at least 40 px | 390px | PASS | ok |
| 182 | 10 This is <name>'s shift | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 183 | Till buttons (existing till UI, not changed) | 10 This is <name>'s shift: buttons at least 40 px | 390px | PASS | ok |
| 184 | 10 This is <name>'s shift | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 185 | 10 This is <name>'s shift | Help opens topic 10 for this screen | 390px | PASS | got ""Ini shift <nama>"" |
| 186 | 10 This is <name>'s shift | topic 10 lists its 4 steps | 390px | PASS | 4 listed |
| 187 | 10 This is <name>'s shift | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 188 | 10 This is <name>'s shift | help closes with its own Close button | 390px | PASS |  |
| 189 | 10 This is <name>'s shift | Help in English opens topic 10 | 390px | PASS | got ""This is <name>'s shift"" |
| 190 | 10 This is <name>'s shift | Help in English lists its 4 steps | 390px | PASS | 4 listed |
| 191 | Test mode (team only) | orange TEST MODE banner shows, as before | 390px | PASS |  |
| 192 | Test mode (team only): Home | no horizontal overflow | 390px | PASS | overflow 0px |
| 193 | Test mode (team only): Home | guide buttons at least 40 px | 390px | PASS | ok |
| 194 | Test mode (team only): Home | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 195 | Till buttons (existing till UI, not changed) | Test mode (team only): Home: buttons at least 40 px | 390px | PASS | ok |
| 196 | Test mode (team only): Home | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 58 |
| 197 | Test mode (team only): Home | Help opens the topic list on Home | 390px | PASS |  |
| 198 | Test mode (team only): Home | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 199 | Test mode (team only): Home | help closes with its own Close button | 390px | PASS |  |
| 200 | Test mode (team only): Home | Help in English shows the topic list | 390px | PASS | Help |
| 201 | Test mode (team only): Sell | no horizontal overflow | 390px | PASS | overflow 0px |
| 202 | Test mode (team only): Sell | guide buttons at least 40 px | 390px | PASS | ok |
| 203 | Test mode (team only): Sell | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 204 | Till buttons (existing till UI, not changed) | Test mode (team only): Sell: buttons at least 40 px | 390px | PASS | ok |
| 205 | Test mode (team only): Sell | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 60 |
| 206 | Test mode (team only): Sell | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 207 | Test mode (team only): Sell | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 208 | Test mode (team only): Sell | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 209 | Test mode (team only): Sell | help closes with its own Close button | 390px | PASS |  |
| 210 | Test mode (team only): Sell | Help in English opens topic 3 | 390px | PASS | got "Sell" |
| 211 | Test mode (team only): Sell | Help in English lists its 15 steps | 390px | PASS | 15 listed |
| 212 | 9 Handover (incoming, before sign-in) | no horizontal overflow | 390px | PASS | overflow 0px |
| 213 | 9 Handover (incoming, before sign-in) | guide buttons at least 40 px | 390px | PASS | ok |
| 214 | 9 Handover (incoming, before sign-in) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 215 | Till buttons (existing till UI, not changed) | 9 Handover (incoming, before sign-in): buttons at least 40 px | 390px | PASS | ok |
| 216 | 9 Handover (incoming, before sign-in) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 217 | 9 Handover (incoming, before sign-in) | Help opens topic 9 for this screen | 390px | PASS | got "Serah shift kepada PT seterusnya" |
| 218 | 9 Handover (incoming, before sign-in) | topic 9 lists its 16 steps | 390px | PASS | 16 listed |
| 219 | 9 Handover (incoming, before sign-in) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 220 | 9 Handover (incoming, before sign-in) | help closes with its own Close button | 390px | PASS |  |
| 221 | 9 Handover (incoming, before sign-in) | Help in English opens topic 9 | 390px | PASS | got "Hand over to the next PT" |
| 222 | 9 Handover (incoming, before sign-in) | Help in English lists its 16 steps | 390px | PASS | 16 listed |
| 223 | 1 Sign-in screen | no horizontal overflow | 360px | PASS | overflow 0px |
| 224 | 1 Sign-in screen | guide buttons at least 40 px | 360px | PASS | ok |
| 225 | 1 Sign-in screen | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 226 | Till buttons (existing till UI, not changed) | 1 Sign-in screen: buttons at least 40 px | 360px | PASS | ok |
| 227 | 1 Sign-in screen | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 228 | 1 Sign-in screen | Help opens topic 1 for this screen | 360px | PASS | got "Log masuk dengan PIN anda" |
| 229 | 1 Sign-in screen | topic 1 lists its 4 steps | 360px | PASS | 4 listed |
| 230 | 1 Sign-in screen | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 231 | 1 Sign-in screen | help closes with its own Close button | 360px | PASS |  |
| 232 | 1 Sign-in screen | Help in English opens topic 1 | 360px | PASS | got "Sign in with your PIN" |
| 233 | 1 Sign-in screen | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 234 | 1 Sign-in screen | EN switch changes the guide text | 360px | PASS |  |
| 235 | 1 Sign-in screen | BM switch changes the guide text back | 360px | PASS |  |
| 236 | 1 Sign-in screen | language choice is remembered after reload | 360px | PASS |  |
| 237 | 1 Topics | topic list (BM) shows all 11 topics and no test-mode topic | 360px | PASS | 11/11 listed; test-mode topic shown: false |
| 238 | 1 Topics | topic list (EN) shows all 11 topics and no test-mode topic | 360px | PASS | 11/11 listed; test-mode topic shown: false |
| 239 | 1 Topics | open topic 1 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 240 | 1 Topics | open topic 2 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 241 | 1 Topics | open topic 3 (15 steps, pictures load) | 360px | PASS | 15 steps, 15/15 pictures |
| 242 | 1 Topics | open topic 4 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 243 | 1 Topics | open topic 5 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 244 | 1 Topics | open topic 6 (7 steps, pictures load) | 360px | PASS | 7 steps, 7/7 pictures |
| 245 | 1 Topics | open topic 7 (6 steps, pictures load) | 360px | PASS | 6 steps, 6/6 pictures |
| 246 | 1 Topics | open topic 8 (6 steps, pictures load) | 360px | PASS | 6 steps, 6/6 pictures |
| 247 | 1 Topics | open topic 9 (16 steps, pictures load) | 360px | PASS | 16 steps, 16/16 pictures |
| 248 | 1 Topics | open topic 10 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 249 | 1 Topics | open topic 11 (8 steps, pictures load) | 360px | PASS | 8 steps, 8/8 pictures |
| 250 | 1 Walkthrough | walkthrough card 1 shows "Log masuk" | 360px | PASS | got "Log masuk" |
| 251 | 1 Walkthrough | walkthrough card 2 shows "Mula shift" | 360px | PASS | got "Mula shift" |
| 252 | 1 Walkthrough | walkthrough card 3 shows "Jual" | 360px | PASS | got "Jual" |
| 253 | 1 Walkthrough | walkthrough card 4 shows "Serah shift" | 360px | PASS | got "Serah shift" |
| 254 | 1 Walkthrough | walkthrough card 5 shows "Tamat hari" | 360px | PASS | got "Tamat hari" |
| 255 | 1 Walkthrough | walkthrough: Next to the end, then Done closes it | 360px | PASS |  |
| 256 | 1 Walkthrough | walkthrough reopens from Help and Skip closes it | 360px | PASS |  |
| 257 | 1 First sign-in | walkthrough opens by itself on the first sign-in | 360px | PASS | got "Log masuk" |
| 258 | 1 First sign-in | Skip mid-way closes the walkthrough | 360px | PASS |  |
| 259 | 1 First sign-in | walkthrough does not come back after it was seen | 360px | PASS |  |
| 260 | 1 Console and network | no console errors, failed requests or HTTP errors on the sign-in flow | 360px | PASS | none |
| 261 | 2 Home (owner) | no horizontal overflow | 360px | PASS | overflow 0px |
| 262 | 2 Home (owner) | guide buttons at least 40 px | 360px | PASS | ok |
| 263 | 2 Home (owner) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 264 | Till buttons (existing till UI, not changed) | 2 Home (owner): buttons at least 40 px | 360px | PASS | ok |
| 265 | 2 Home (owner) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 266 | 2 Home (owner) | Help opens the topic list on Home | 360px | PASS |  |
| 267 | 2 Home (owner) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 268 | 2 Home (owner) | help closes with its own Close button | 360px | PASS |  |
| 269 | 2 Home (owner) | Help in English shows the topic list | 360px | PASS | Help |
| 270 | 2 Home (owner) | EN switch changes the guide text | 360px | PASS |  |
| 271 | 2 Home (owner) | BM switch changes the guide text back | 360px | PASS |  |
| 272 | 2 Home (owner) | language choice is remembered after reload | 360px | PASS |  |
| 273 | 3 Sell | no horizontal overflow | 360px | PASS | overflow 0px |
| 274 | 3 Sell | guide buttons at least 40 px | 360px | PASS | ok |
| 275 | 3 Sell | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 276 | Till buttons (existing till UI, not changed) | 3 Sell: buttons at least 40 px | 360px | PASS | ok |
| 277 | 3 Sell | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 12 |
| 278 | 3 Sell | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 279 | 3 Sell | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 280 | 3 Sell | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 281 | 3 Sell | help closes with its own Close button | 360px | PASS |  |
| 282 | 3 Sell | Help in English opens topic 3 | 360px | PASS | got "Sell" |
| 283 | 3 Sell | Help in English lists its 15 steps | 360px | PASS | 15 listed |
| 284 | 3 Cart | no horizontal overflow | 360px | PASS | overflow 0px |
| 285 | 3 Cart | guide buttons at least 40 px | 360px | PASS | ok |
| 286 | 3 Cart | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 287 | Till buttons (existing till UI, not changed) | 3 Cart: buttons at least 40 px | 360px | PASS | ok |
| 288 | 3 Cart | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 289 | 3 Cart | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 290 | 3 Cart | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 291 | 3 Cart | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 292 | 3 Cart | help closes with its own Close button | 360px | PASS |  |
| 293 | 3 Cart | Help in English opens topic 3 | 360px | PASS | got "Sell" |
| 294 | 3 Cart | Help in English lists its 15 steps | 360px | PASS | 15 listed |
| 295 | 3 Payment | payment sheet opens | 360px | PASS |  |
| 296 | 3 Payment | complete a cash sale (mock accepts) | 360px | PASS |  |
| 297 | 5 Refill | no horizontal overflow | 360px | PASS | overflow 0px |
| 298 | 5 Refill | guide buttons at least 40 px | 360px | PASS | ok |
| 299 | 5 Refill | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 300 | Till buttons (existing till UI, not changed) | 5 Refill: buttons at least 40 px | 360px | PASS | ok |
| 301 | 5 Refill | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 302 | 5 Refill | Help opens topic 5 for this screen | 360px | PASS | got "Isi semula display" |
| 303 | 5 Refill | topic 5 lists its 4 steps | 360px | PASS | 4 listed |
| 304 | 5 Refill | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 305 | 5 Refill | help closes with its own Close button | 360px | PASS |  |
| 306 | 5 Refill | Help in English opens topic 5 | 360px | PASS | got "Refill the display" |
| 307 | 5 Refill | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 308 | 4 Void | no horizontal overflow | 360px | PASS | overflow 0px |
| 309 | 4 Void | guide buttons at least 40 px | 360px | PASS | ok |
| 310 | 4 Void | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 311 | Till buttons (existing till UI, not changed) | 4 Void: buttons at least 40 px | 360px | PASS | ok |
| 312 | 4 Void | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 313 | 4 Void | Help opens topic 4 for this screen | 360px | PASS | got "Batalkan jualan (Void)" |
| 314 | 4 Void | topic 4 lists its 4 steps | 360px | PASS | 4 listed |
| 315 | 4 Void | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 316 | 4 Void | help closes with its own Close button | 360px | PASS |  |
| 317 | 4 Void | Help in English opens topic 4 | 360px | PASS | got "Void a sale" |
| 318 | 4 Void | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 319 | 6 Damaged sock | no horizontal overflow | 360px | PASS | overflow 0px |
| 320 | 6 Damaged sock | guide buttons at least 40 px | 360px | PASS | ok |
| 321 | 6 Damaged sock | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 322 | Till buttons (existing till UI, not changed) | 6 Damaged sock: buttons at least 40 px | 360px | PASS | ok |
| 323 | 6 Damaged sock | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 324 | 6 Damaged sock | Help opens topic 6 for this screen | 360px | PASS | got "Sock rosak" |
| 325 | 6 Damaged sock | topic 6 lists its 7 steps | 360px | PASS | 7 listed |
| 326 | 6 Damaged sock | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 327 | 6 Damaged sock | help closes with its own Close button | 360px | PASS |  |
| 328 | 6 Damaged sock | Help in English opens topic 6 | 360px | PASS | got "Damaged sock" |
| 329 | 6 Damaged sock | Help in English lists its 7 steps | 360px | PASS | 7 listed |
| 330 | 7 Online exchange | no horizontal overflow | 360px | PASS | overflow 0px |
| 331 | 7 Online exchange | guide buttons at least 40 px | 360px | PASS | ok |
| 332 | 7 Online exchange | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 333 | Till buttons (existing till UI, not changed) | 7 Online exchange: buttons at least 40 px | 360px | PASS | ok |
| 334 | 7 Online exchange | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 335 | 7 Online exchange | Help opens topic 7 for this screen | 360px | PASS | got "Pertukaran online" |
| 336 | 7 Online exchange | topic 7 lists its 6 steps | 360px | PASS | 6 listed |
| 337 | 7 Online exchange | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 338 | 7 Online exchange | help closes with its own Close button | 360px | PASS |  |
| 339 | 7 Online exchange | Help in English opens topic 7 | 360px | PASS | got "Online exchange" |
| 340 | 7 Online exchange | Help in English lists its 6 steps | 360px | PASS | 6 listed |
| 341 | 8 Sync list | Sync list sheet opens | 360px | PASS |  |
| 342 | 9 Handover (outgoing) | no horizontal overflow | 360px | PASS | overflow 0px |
| 343 | 9 Handover (outgoing) | guide buttons at least 40 px | 360px | PASS | ok |
| 344 | 9 Handover (outgoing) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 345 | Till buttons (existing till UI, not changed) | 9 Handover (outgoing): buttons at least 40 px | 360px | PASS | ok |
| 346 | 9 Handover (outgoing) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 347 | 9 Handover (outgoing) | Help opens topic 9 for this screen | 360px | PASS | got "Serah shift kepada PT seterusnya" |
| 348 | 9 Handover (outgoing) | topic 9 lists its 16 steps | 360px | PASS | 16 listed |
| 349 | 9 Handover (outgoing) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 350 | 9 Handover (outgoing) | help closes with its own Close button | 360px | PASS |  |
| 351 | 9 Handover (outgoing) | Help in English opens topic 9 | 360px | PASS | got "Hand over to the next PT" |
| 352 | 9 Handover (outgoing) | Help in English lists its 16 steps | 360px | PASS | 16 listed |
| 353 | 9 Handover (outgoing) | every DISPLAY box starts empty (4 boxes) | 360px | PASS | all blank |
| 354 | 9 Handover (outgoing) | each DISPLAY box shows a grey "target" hint | 360px | PASS | target 6 / target 6 / target 6 |
| 355 | 9 Handover (outgoing) | submit stays disabled while boxes are blank | 360px | PASS |  |
| 356 | 11 End of day | no horizontal overflow | 360px | PASS | overflow 0px |
| 357 | 11 End of day | guide buttons at least 40 px | 360px | PASS | ok |
| 358 | 11 End of day | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 359 | Till buttons (existing till UI, not changed) | 11 End of day: buttons at least 40 px | 360px | PASS | ok |
| 360 | 11 End of day | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 361 | 11 End of day | Help opens topic 11 for this screen | 360px | PASS | got "Tamat hari" |
| 362 | 11 End of day | topic 11 lists its 8 steps | 360px | PASS | 8 listed |
| 363 | 11 End of day | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 364 | 11 End of day | help closes with its own Close button | 360px | PASS |  |
| 365 | 11 End of day | Help in English opens topic 11 | 360px | PASS | got "End of day" |
| 366 | 11 End of day | Help in English lists its 8 steps | 360px | PASS | 8 listed |
| 367 | 11 End of day | every DISPLAY box starts empty (4 boxes) | 360px | PASS | all blank |
| 368 | 11 End of day | each DISPLAY box shows a grey "target" hint | 360px | PASS | target 6 / target 6 / target 6 |
| 369 | 11 End of day | submit stays disabled while boxes are blank | 360px | PASS |  |
| 370 | 11 Shift result (after end of day) | no horizontal overflow | 360px | PASS | overflow 0px |
| 371 | 11 Shift result (after end of day) | guide buttons at least 40 px | 360px | PASS | ok |
| 372 | 11 Shift result (after end of day) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 373 | Till buttons (existing till UI, not changed) | 11 Shift result (after end of day): buttons at least 40 px | 360px | PASS | ok |
| 374 | 11 Shift result (after end of day) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 375 | 11 Shift result (after end of day) | Help opens topic 11 for this screen | 360px | PASS | got "Tamat hari" |
| 376 | 11 Shift result (after end of day) | topic 11 lists its 8 steps | 360px | PASS | 8 listed |
| 377 | 11 Shift result (after end of day) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 378 | 11 Shift result (after end of day) | help closes with its own Close button | 360px | PASS |  |
| 379 | 11 Shift result (after end of day) | Help in English opens topic 11 | 360px | PASS | got "End of day" |
| 380 | 11 Shift result (after end of day) | Help in English lists its 8 steps | 360px | PASS | 8 listed |
| 381 | 1 Console and network | no console errors, failed requests or HTTP errors on the till | 360px | PASS | none |
| 382 | 2 Start shift (no shift open) | no horizontal overflow | 360px | PASS | overflow 0px |
| 383 | 2 Start shift (no shift open) | guide buttons at least 40 px | 360px | PASS | ok |
| 384 | 2 Start shift (no shift open) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 385 | Till buttons (existing till UI, not changed) | 2 Start shift (no shift open): buttons at least 40 px | 360px | PASS | ok |
| 386 | 2 Start shift (no shift open) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 387 | 2 Start shift (no shift open) | Help opens the topic list on Home | 360px | PASS |  |
| 388 | 2 Start shift (no shift open) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 389 | 2 Start shift (no shift open) | help closes with its own Close button | 360px | PASS |  |
| 390 | 2 Start shift (no shift open) | Help in English shows the topic list | 360px | PASS | Help |
| 391 | 2 Start shift screen | no horizontal overflow | 360px | PASS | overflow 0px |
| 392 | 2 Start shift screen | guide buttons at least 40 px | 360px | PASS | ok |
| 393 | 2 Start shift screen | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 394 | Till buttons (existing till UI, not changed) | 2 Start shift screen: buttons at least 40 px | 360px | PASS | ok |
| 395 | 2 Start shift screen | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 396 | 2 Start shift screen | Help opens topic 2 for this screen | 360px | PASS | got "Mula shift anda" |
| 397 | 2 Start shift screen | topic 2 lists its 4 steps | 360px | PASS | 4 listed |
| 398 | 2 Start shift screen | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 399 | 2 Start shift screen | help closes with its own Close button | 360px | PASS |  |
| 400 | 2 Start shift screen | Help in English opens topic 2 | 360px | PASS | got "Start your shift" |
| 401 | 2 Start shift screen | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 402 | 10 This is <name>'s shift | no horizontal overflow | 360px | PASS | overflow 0px |
| 403 | 10 This is <name>'s shift | guide buttons at least 40 px | 360px | PASS | ok |
| 404 | 10 This is <name>'s shift | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 405 | Till buttons (existing till UI, not changed) | 10 This is <name>'s shift: buttons at least 40 px | 360px | PASS | ok |
| 406 | 10 This is <name>'s shift | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 407 | 10 This is <name>'s shift | Help opens topic 10 for this screen | 360px | PASS | got ""Ini shift <nama>"" |
| 408 | 10 This is <name>'s shift | topic 10 lists its 4 steps | 360px | PASS | 4 listed |
| 409 | 10 This is <name>'s shift | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 410 | 10 This is <name>'s shift | help closes with its own Close button | 360px | PASS |  |
| 411 | 10 This is <name>'s shift | Help in English opens topic 10 | 360px | PASS | got ""This is <name>'s shift"" |
| 412 | 10 This is <name>'s shift | Help in English lists its 4 steps | 360px | PASS | 4 listed |
| 413 | Test mode (team only) | orange TEST MODE banner shows, as before | 360px | PASS |  |
| 414 | Test mode (team only): Home | no horizontal overflow | 360px | PASS | overflow 0px |
| 415 | Test mode (team only): Home | guide buttons at least 40 px | 360px | PASS | ok |
| 416 | Test mode (team only): Home | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 417 | Till buttons (existing till UI, not changed) | Test mode (team only): Home: buttons at least 40 px | 360px | PASS | ok |
| 418 | Test mode (team only): Home | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 58 |
| 419 | Test mode (team only): Home | Help opens the topic list on Home | 360px | PASS |  |
| 420 | Test mode (team only): Home | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 421 | Test mode (team only): Home | help closes with its own Close button | 360px | PASS |  |
| 422 | Test mode (team only): Home | Help in English shows the topic list | 360px | PASS | Help |
| 423 | Test mode (team only): Sell | no horizontal overflow | 360px | PASS | overflow 0px |
| 424 | Test mode (team only): Sell | guide buttons at least 40 px | 360px | PASS | ok |
| 425 | Test mode (team only): Sell | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 426 | Till buttons (existing till UI, not changed) | Test mode (team only): Sell: buttons at least 40 px | 360px | PASS | ok |
| 427 | Test mode (team only): Sell | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 60 |
| 428 | Test mode (team only): Sell | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 429 | Test mode (team only): Sell | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 430 | Test mode (team only): Sell | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 431 | Test mode (team only): Sell | help closes with its own Close button | 360px | PASS |  |
| 432 | Test mode (team only): Sell | Help in English opens topic 3 | 360px | PASS | got "Sell" |
| 433 | Test mode (team only): Sell | Help in English lists its 15 steps | 360px | PASS | 15 listed |
| 434 | 9 Handover (incoming, before sign-in) | no horizontal overflow | 360px | PASS | overflow 0px |
| 435 | 9 Handover (incoming, before sign-in) | guide buttons at least 40 px | 360px | PASS | ok |
| 436 | 9 Handover (incoming, before sign-in) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 437 | Till buttons (existing till UI, not changed) | 9 Handover (incoming, before sign-in): buttons at least 40 px | 360px | PASS | ok |
| 438 | 9 Handover (incoming, before sign-in) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 439 | 9 Handover (incoming, before sign-in) | Help opens topic 9 for this screen | 360px | PASS | got "Serah shift kepada PT seterusnya" |
| 440 | 9 Handover (incoming, before sign-in) | topic 9 lists its 16 steps | 360px | PASS | 16 listed |
| 441 | 9 Handover (incoming, before sign-in) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 442 | 9 Handover (incoming, before sign-in) | help closes with its own Close button | 360px | PASS |  |
| 443 | 9 Handover (incoming, before sign-in) | Help in English opens topic 9 | 360px | PASS | got "Hand over to the next PT" |
| 444 | 9 Handover (incoming, before sign-in) | Help in English lists its 16 steps | 360px | PASS | 16 listed |
