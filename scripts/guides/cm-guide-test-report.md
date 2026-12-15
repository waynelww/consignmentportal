# Central Market till guide: test results

Run 2026-12-15T08:08:47.471Z against http://localhost:3100. Viewports: 390px, 360px.
Result: 362 PASS, 0 FAIL.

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
| 10 | 1 Sign-in screen | EN switch changes the guide text | 390px | PASS |  |
| 11 | 1 Sign-in screen | BM switch changes the guide text back | 390px | PASS |  |
| 12 | 1 Sign-in screen | language choice is remembered after reload | 390px | PASS |  |
| 13 | 1 Topics | open topic 1 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 14 | 1 Topics | open topic 2 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 15 | 1 Topics | open topic 3 (15 steps, pictures load) | 390px | PASS | 15 steps, 15/15 pictures |
| 16 | 1 Topics | open topic 4 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 17 | 1 Topics | open topic 5 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 18 | 1 Topics | open topic 6 (7 steps, pictures load) | 390px | PASS | 7 steps, 7/7 pictures |
| 19 | 1 Topics | open topic 7 (6 steps, pictures load) | 390px | PASS | 6 steps, 6/6 pictures |
| 20 | 1 Topics | open topic 8 (6 steps, pictures load) | 390px | PASS | 6 steps, 6/6 pictures |
| 21 | 1 Topics | open topic 9 (16 steps, pictures load) | 390px | PASS | 16 steps, 16/16 pictures |
| 22 | 1 Topics | open topic 10 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 23 | 1 Topics | open topic 11 (8 steps, pictures load) | 390px | PASS | 8 steps, 8/8 pictures |
| 24 | 1 Topics | open topic 12 (4 steps, pictures load) | 390px | PASS | 4 steps, 4/4 pictures |
| 25 | 1 Walkthrough | walkthrough card 1 shows "Log masuk" | 390px | PASS | got "Log masuk" |
| 26 | 1 Walkthrough | walkthrough card 2 shows "Mula shift" | 390px | PASS | got "Mula shift" |
| 27 | 1 Walkthrough | walkthrough card 3 shows "Jual" | 390px | PASS | got "Jual" |
| 28 | 1 Walkthrough | walkthrough card 4 shows "Serah shift" | 390px | PASS | got "Serah shift" |
| 29 | 1 Walkthrough | walkthrough card 5 shows "Tamat hari" | 390px | PASS | got "Tamat hari" |
| 30 | 1 Walkthrough | walkthrough: Next to the end, then Done closes it | 390px | PASS |  |
| 31 | 1 Walkthrough | walkthrough reopens from Help and Skip closes it | 390px | PASS |  |
| 32 | 1 First sign-in | walkthrough opens by itself on the first sign-in | 390px | PASS | got "Log masuk" |
| 33 | 1 First sign-in | Skip mid-way closes the walkthrough | 390px | PASS |  |
| 34 | 1 First sign-in | walkthrough does not come back after it was seen | 390px | PASS |  |
| 35 | 1 Console and network | no console errors, failed requests or HTTP errors on the sign-in flow | 390px | PASS | none |
| 36 | 2 Home (owner) | no horizontal overflow | 390px | PASS | overflow 0px |
| 37 | 2 Home (owner) | guide buttons at least 40 px | 390px | PASS | ok |
| 38 | 2 Home (owner) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 39 | Till buttons (existing till UI, not changed) | 2 Home (owner): buttons at least 40 px | 390px | PASS | ok |
| 40 | 2 Home (owner) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 41 | 2 Home (owner) | Help opens the topic list on Home | 390px | PASS |  |
| 42 | 2 Home (owner) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 43 | 2 Home (owner) | help closes with its own Close button | 390px | PASS |  |
| 44 | 2 Home (owner) | EN switch changes the guide text | 390px | PASS |  |
| 45 | 2 Home (owner) | BM switch changes the guide text back | 390px | PASS |  |
| 46 | 2 Home (owner) | language choice is remembered after reload | 390px | PASS |  |
| 47 | 3 Sell | no horizontal overflow | 390px | PASS | overflow 0px |
| 48 | 3 Sell | guide buttons at least 40 px | 390px | PASS | ok |
| 49 | 3 Sell | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 50 | Till buttons (existing till UI, not changed) | 3 Sell: buttons at least 40 px | 390px | PASS | ok |
| 51 | 3 Sell | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 12 |
| 52 | 3 Sell | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 53 | 3 Sell | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 54 | 3 Sell | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 55 | 3 Sell | help closes with its own Close button | 390px | PASS |  |
| 56 | 3 Cart | no horizontal overflow | 390px | PASS | overflow 0px |
| 57 | 3 Cart | guide buttons at least 40 px | 390px | PASS | ok |
| 58 | 3 Cart | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 59 | Till buttons (existing till UI, not changed) | 3 Cart: buttons at least 40 px | 390px | PASS | ok |
| 60 | 3 Cart | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 61 | 3 Cart | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 62 | 3 Cart | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 63 | 3 Cart | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 64 | 3 Cart | help closes with its own Close button | 390px | PASS |  |
| 65 | 3 Payment | payment sheet opens | 390px | PASS |  |
| 66 | 3 Payment | complete a cash sale (mock accepts) | 390px | PASS |  |
| 67 | 5 Refill | no horizontal overflow | 390px | PASS | overflow 0px |
| 68 | 5 Refill | guide buttons at least 40 px | 390px | PASS | ok |
| 69 | 5 Refill | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 70 | Till buttons (existing till UI, not changed) | 5 Refill: buttons at least 40 px | 390px | PASS | ok |
| 71 | 5 Refill | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 72 | 5 Refill | Help opens topic 5 for this screen | 390px | PASS | got "Isi semula display" |
| 73 | 5 Refill | topic 5 lists its 4 steps | 390px | PASS | 4 listed |
| 74 | 5 Refill | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 75 | 5 Refill | help closes with its own Close button | 390px | PASS |  |
| 76 | 4 Void | no horizontal overflow | 390px | PASS | overflow 0px |
| 77 | 4 Void | guide buttons at least 40 px | 390px | PASS | ok |
| 78 | 4 Void | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 79 | Till buttons (existing till UI, not changed) | 4 Void: buttons at least 40 px | 390px | PASS | ok |
| 80 | 4 Void | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 81 | 4 Void | Help opens topic 4 for this screen | 390px | PASS | got "Batalkan jualan (Void)" |
| 82 | 4 Void | topic 4 lists its 4 steps | 390px | PASS | 4 listed |
| 83 | 4 Void | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 84 | 4 Void | help closes with its own Close button | 390px | PASS |  |
| 85 | 6 Damaged sock | no horizontal overflow | 390px | PASS | overflow 0px |
| 86 | 6 Damaged sock | guide buttons at least 40 px | 390px | PASS | ok |
| 87 | 6 Damaged sock | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 88 | Till buttons (existing till UI, not changed) | 6 Damaged sock: buttons at least 40 px | 390px | PASS | ok |
| 89 | 6 Damaged sock | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 90 | 6 Damaged sock | Help opens topic 6 for this screen | 390px | PASS | got "Sock rosak" |
| 91 | 6 Damaged sock | topic 6 lists its 7 steps | 390px | PASS | 7 listed |
| 92 | 6 Damaged sock | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 93 | 6 Damaged sock | help closes with its own Close button | 390px | PASS |  |
| 94 | 7 Online exchange | no horizontal overflow | 390px | PASS | overflow 0px |
| 95 | 7 Online exchange | guide buttons at least 40 px | 390px | PASS | ok |
| 96 | 7 Online exchange | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 97 | Till buttons (existing till UI, not changed) | 7 Online exchange: buttons at least 40 px | 390px | PASS | ok |
| 98 | 7 Online exchange | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 99 | 7 Online exchange | Help opens topic 7 for this screen | 390px | PASS | got "Pertukaran online" |
| 100 | 7 Online exchange | topic 7 lists its 6 steps | 390px | PASS | 6 listed |
| 101 | 7 Online exchange | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 102 | 7 Online exchange | help closes with its own Close button | 390px | PASS |  |
| 103 | 8 Sync list | Sync list sheet opens | 390px | PASS |  |
| 104 | 9 Handover (outgoing) | no horizontal overflow | 390px | PASS | overflow 0px |
| 105 | 9 Handover (outgoing) | guide buttons at least 40 px | 390px | PASS | ok |
| 106 | 9 Handover (outgoing) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 107 | Till buttons (existing till UI, not changed) | 9 Handover (outgoing): buttons at least 40 px | 390px | PASS | ok |
| 108 | 9 Handover (outgoing) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 109 | 9 Handover (outgoing) | Help opens topic 9 for this screen | 390px | PASS | got "Serah shift kepada PT seterusnya" |
| 110 | 9 Handover (outgoing) | topic 9 lists its 16 steps | 390px | PASS | 16 listed |
| 111 | 9 Handover (outgoing) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 112 | 9 Handover (outgoing) | help closes with its own Close button | 390px | PASS |  |
| 113 | 9 Handover (outgoing) | every DISPLAY box starts empty (4 boxes) | 390px | PASS | all blank |
| 114 | 9 Handover (outgoing) | each DISPLAY box shows a grey "target" hint | 390px | PASS | target 6 / target 6 / target 6 |
| 115 | 9 Handover (outgoing) | submit stays disabled while boxes are blank | 390px | PASS |  |
| 116 | 11 End of day | no horizontal overflow | 390px | PASS | overflow 0px |
| 117 | 11 End of day | guide buttons at least 40 px | 390px | PASS | ok |
| 118 | 11 End of day | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 119 | Till buttons (existing till UI, not changed) | 11 End of day: buttons at least 40 px | 390px | PASS | ok |
| 120 | 11 End of day | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 121 | 11 End of day | Help opens topic 11 for this screen | 390px | PASS | got "Tamat hari" |
| 122 | 11 End of day | topic 11 lists its 8 steps | 390px | PASS | 8 listed |
| 123 | 11 End of day | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 124 | 11 End of day | help closes with its own Close button | 390px | PASS |  |
| 125 | 11 End of day | every DISPLAY box starts empty (4 boxes) | 390px | PASS | all blank |
| 126 | 11 End of day | each DISPLAY box shows a grey "target" hint | 390px | PASS | target 6 / target 6 / target 6 |
| 127 | 11 End of day | submit stays disabled while boxes are blank | 390px | PASS |  |
| 128 | 1 Console and network | no console errors, failed requests or HTTP errors on the till | 390px | PASS | none |
| 129 | 2 Start shift (no shift open) | no horizontal overflow | 390px | PASS | overflow 0px |
| 130 | 2 Start shift (no shift open) | guide buttons at least 40 px | 390px | PASS | ok |
| 131 | 2 Start shift (no shift open) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 132 | Till buttons (existing till UI, not changed) | 2 Start shift (no shift open): buttons at least 40 px | 390px | PASS | ok |
| 133 | 2 Start shift (no shift open) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 134 | 2 Start shift (no shift open) | Help opens the topic list on Home | 390px | PASS |  |
| 135 | 2 Start shift (no shift open) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 136 | 2 Start shift (no shift open) | help closes with its own Close button | 390px | PASS |  |
| 137 | 2 Start shift screen | no horizontal overflow | 390px | PASS | overflow 0px |
| 138 | 2 Start shift screen | guide buttons at least 40 px | 390px | PASS | ok |
| 139 | 2 Start shift screen | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 140 | Till buttons (existing till UI, not changed) | 2 Start shift screen: buttons at least 40 px | 390px | PASS | ok |
| 141 | 2 Start shift screen | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 142 | 2 Start shift screen | Help opens topic 2 for this screen | 390px | PASS | got "Mula shift anda" |
| 143 | 2 Start shift screen | topic 2 lists its 4 steps | 390px | PASS | 4 listed |
| 144 | 2 Start shift screen | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 145 | 2 Start shift screen | help closes with its own Close button | 390px | PASS |  |
| 146 | 10 This is <name>'s shift | no horizontal overflow | 390px | PASS | overflow 0px |
| 147 | 10 This is <name>'s shift | guide buttons at least 40 px | 390px | PASS | ok |
| 148 | 10 This is <name>'s shift | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 149 | Till buttons (existing till UI, not changed) | 10 This is <name>'s shift: buttons at least 40 px | 390px | PASS | ok |
| 150 | 10 This is <name>'s shift | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 151 | 10 This is <name>'s shift | Help opens topic 10 for this screen | 390px | PASS | got ""Ini shift <nama>"" |
| 152 | 10 This is <name>'s shift | topic 10 lists its 4 steps | 390px | PASS | 4 listed |
| 153 | 10 This is <name>'s shift | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 154 | 10 This is <name>'s shift | help closes with its own Close button | 390px | PASS |  |
| 155 | 12 Test mode | orange TEST MODE banner shows | 390px | PASS |  |
| 156 | 12 Test mode (Home) | no horizontal overflow | 390px | PASS | overflow 0px |
| 157 | 12 Test mode (Home) | guide buttons at least 40 px | 390px | PASS | ok |
| 158 | 12 Test mode (Home) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 159 | Till buttons (existing till UI, not changed) | 12 Test mode (Home): buttons at least 40 px | 390px | PASS | ok |
| 160 | 12 Test mode (Home) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 58 |
| 161 | 12 Test mode (Home) | Help opens the topic list on Home | 390px | PASS |  |
| 162 | 12 Test mode (Home) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 163 | 12 Test mode (Home) | help closes with its own Close button | 390px | PASS |  |
| 164 | 12 Test mode (Sell) | no horizontal overflow | 390px | PASS | overflow 0px |
| 165 | 12 Test mode (Sell) | guide buttons at least 40 px | 390px | PASS | ok |
| 166 | 12 Test mode (Sell) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 167 | Till buttons (existing till UI, not changed) | 12 Test mode (Sell): buttons at least 40 px | 390px | PASS | ok |
| 168 | 12 Test mode (Sell) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 60 |
| 169 | 12 Test mode (Sell) | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 170 | 12 Test mode (Sell) | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 171 | 12 Test mode (Sell) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 172 | 12 Test mode (Sell) | help closes with its own Close button | 390px | PASS |  |
| 173 | 9 Handover (incoming, before sign-in) | no horizontal overflow | 390px | PASS | overflow 0px |
| 174 | 9 Handover (incoming, before sign-in) | guide buttons at least 40 px | 390px | PASS | ok |
| 175 | 9 Handover (incoming, before sign-in) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 176 | Till buttons (existing till UI, not changed) | 9 Handover (incoming, before sign-in): buttons at least 40 px | 390px | PASS | ok |
| 177 | 9 Handover (incoming, before sign-in) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 178 | 9 Handover (incoming, before sign-in) | Help opens topic 9 for this screen | 390px | PASS | got "Serah shift kepada PT seterusnya" |
| 179 | 9 Handover (incoming, before sign-in) | topic 9 lists its 16 steps | 390px | PASS | 16 listed |
| 180 | 9 Handover (incoming, before sign-in) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 181 | 9 Handover (incoming, before sign-in) | help closes with its own Close button | 390px | PASS |  |
| 182 | 1 Sign-in screen | no horizontal overflow | 360px | PASS | overflow 0px |
| 183 | 1 Sign-in screen | guide buttons at least 40 px | 360px | PASS | ok |
| 184 | 1 Sign-in screen | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 185 | Till buttons (existing till UI, not changed) | 1 Sign-in screen: buttons at least 40 px | 360px | PASS | ok |
| 186 | 1 Sign-in screen | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 187 | 1 Sign-in screen | Help opens topic 1 for this screen | 360px | PASS | got "Log masuk dengan PIN anda" |
| 188 | 1 Sign-in screen | topic 1 lists its 4 steps | 360px | PASS | 4 listed |
| 189 | 1 Sign-in screen | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 190 | 1 Sign-in screen | help closes with its own Close button | 360px | PASS |  |
| 191 | 1 Sign-in screen | EN switch changes the guide text | 360px | PASS |  |
| 192 | 1 Sign-in screen | BM switch changes the guide text back | 360px | PASS |  |
| 193 | 1 Sign-in screen | language choice is remembered after reload | 360px | PASS |  |
| 194 | 1 Topics | open topic 1 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 195 | 1 Topics | open topic 2 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 196 | 1 Topics | open topic 3 (15 steps, pictures load) | 360px | PASS | 15 steps, 15/15 pictures |
| 197 | 1 Topics | open topic 4 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 198 | 1 Topics | open topic 5 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 199 | 1 Topics | open topic 6 (7 steps, pictures load) | 360px | PASS | 7 steps, 7/7 pictures |
| 200 | 1 Topics | open topic 7 (6 steps, pictures load) | 360px | PASS | 6 steps, 6/6 pictures |
| 201 | 1 Topics | open topic 8 (6 steps, pictures load) | 360px | PASS | 6 steps, 6/6 pictures |
| 202 | 1 Topics | open topic 9 (16 steps, pictures load) | 360px | PASS | 16 steps, 16/16 pictures |
| 203 | 1 Topics | open topic 10 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 204 | 1 Topics | open topic 11 (8 steps, pictures load) | 360px | PASS | 8 steps, 8/8 pictures |
| 205 | 1 Topics | open topic 12 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 206 | 1 Walkthrough | walkthrough card 1 shows "Log masuk" | 360px | PASS | got "Log masuk" |
| 207 | 1 Walkthrough | walkthrough card 2 shows "Mula shift" | 360px | PASS | got "Mula shift" |
| 208 | 1 Walkthrough | walkthrough card 3 shows "Jual" | 360px | PASS | got "Jual" |
| 209 | 1 Walkthrough | walkthrough card 4 shows "Serah shift" | 360px | PASS | got "Serah shift" |
| 210 | 1 Walkthrough | walkthrough card 5 shows "Tamat hari" | 360px | PASS | got "Tamat hari" |
| 211 | 1 Walkthrough | walkthrough: Next to the end, then Done closes it | 360px | PASS |  |
| 212 | 1 Walkthrough | walkthrough reopens from Help and Skip closes it | 360px | PASS |  |
| 213 | 1 First sign-in | walkthrough opens by itself on the first sign-in | 360px | PASS | got "Log masuk" |
| 214 | 1 First sign-in | Skip mid-way closes the walkthrough | 360px | PASS |  |
| 215 | 1 First sign-in | walkthrough does not come back after it was seen | 360px | PASS |  |
| 216 | 1 Console and network | no console errors, failed requests or HTTP errors on the sign-in flow | 360px | PASS | none |
| 217 | 2 Home (owner) | no horizontal overflow | 360px | PASS | overflow 0px |
| 218 | 2 Home (owner) | guide buttons at least 40 px | 360px | PASS | ok |
| 219 | 2 Home (owner) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 220 | Till buttons (existing till UI, not changed) | 2 Home (owner): buttons at least 40 px | 360px | PASS | ok |
| 221 | 2 Home (owner) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 222 | 2 Home (owner) | Help opens the topic list on Home | 360px | PASS |  |
| 223 | 2 Home (owner) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 224 | 2 Home (owner) | help closes with its own Close button | 360px | PASS |  |
| 225 | 2 Home (owner) | EN switch changes the guide text | 360px | PASS |  |
| 226 | 2 Home (owner) | BM switch changes the guide text back | 360px | PASS |  |
| 227 | 2 Home (owner) | language choice is remembered after reload | 360px | PASS |  |
| 228 | 3 Sell | no horizontal overflow | 360px | PASS | overflow 0px |
| 229 | 3 Sell | guide buttons at least 40 px | 360px | PASS | ok |
| 230 | 3 Sell | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 231 | Till buttons (existing till UI, not changed) | 3 Sell: buttons at least 40 px | 360px | PASS | ok |
| 232 | 3 Sell | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 12 |
| 233 | 3 Sell | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 234 | 3 Sell | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 235 | 3 Sell | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 236 | 3 Sell | help closes with its own Close button | 360px | PASS |  |
| 237 | 3 Cart | no horizontal overflow | 360px | PASS | overflow 0px |
| 238 | 3 Cart | guide buttons at least 40 px | 360px | PASS | ok |
| 239 | 3 Cart | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 240 | Till buttons (existing till UI, not changed) | 3 Cart: buttons at least 40 px | 360px | PASS | ok |
| 241 | 3 Cart | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 242 | 3 Cart | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 243 | 3 Cart | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 244 | 3 Cart | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 245 | 3 Cart | help closes with its own Close button | 360px | PASS |  |
| 246 | 3 Payment | payment sheet opens | 360px | PASS |  |
| 247 | 3 Payment | complete a cash sale (mock accepts) | 360px | PASS |  |
| 248 | 5 Refill | no horizontal overflow | 360px | PASS | overflow 0px |
| 249 | 5 Refill | guide buttons at least 40 px | 360px | PASS | ok |
| 250 | 5 Refill | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 251 | Till buttons (existing till UI, not changed) | 5 Refill: buttons at least 40 px | 360px | PASS | ok |
| 252 | 5 Refill | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 253 | 5 Refill | Help opens topic 5 for this screen | 360px | PASS | got "Isi semula display" |
| 254 | 5 Refill | topic 5 lists its 4 steps | 360px | PASS | 4 listed |
| 255 | 5 Refill | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 256 | 5 Refill | help closes with its own Close button | 360px | PASS |  |
| 257 | 4 Void | no horizontal overflow | 360px | PASS | overflow 0px |
| 258 | 4 Void | guide buttons at least 40 px | 360px | PASS | ok |
| 259 | 4 Void | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 260 | Till buttons (existing till UI, not changed) | 4 Void: buttons at least 40 px | 360px | PASS | ok |
| 261 | 4 Void | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 262 | 4 Void | Help opens topic 4 for this screen | 360px | PASS | got "Batalkan jualan (Void)" |
| 263 | 4 Void | topic 4 lists its 4 steps | 360px | PASS | 4 listed |
| 264 | 4 Void | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 265 | 4 Void | help closes with its own Close button | 360px | PASS |  |
| 266 | 6 Damaged sock | no horizontal overflow | 360px | PASS | overflow 0px |
| 267 | 6 Damaged sock | guide buttons at least 40 px | 360px | PASS | ok |
| 268 | 6 Damaged sock | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 269 | Till buttons (existing till UI, not changed) | 6 Damaged sock: buttons at least 40 px | 360px | PASS | ok |
| 270 | 6 Damaged sock | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 271 | 6 Damaged sock | Help opens topic 6 for this screen | 360px | PASS | got "Sock rosak" |
| 272 | 6 Damaged sock | topic 6 lists its 7 steps | 360px | PASS | 7 listed |
| 273 | 6 Damaged sock | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 274 | 6 Damaged sock | help closes with its own Close button | 360px | PASS |  |
| 275 | 7 Online exchange | no horizontal overflow | 360px | PASS | overflow 0px |
| 276 | 7 Online exchange | guide buttons at least 40 px | 360px | PASS | ok |
| 277 | 7 Online exchange | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 278 | Till buttons (existing till UI, not changed) | 7 Online exchange: buttons at least 40 px | 360px | PASS | ok |
| 279 | 7 Online exchange | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 280 | 7 Online exchange | Help opens topic 7 for this screen | 360px | PASS | got "Pertukaran online" |
| 281 | 7 Online exchange | topic 7 lists its 6 steps | 360px | PASS | 6 listed |
| 282 | 7 Online exchange | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 283 | 7 Online exchange | help closes with its own Close button | 360px | PASS |  |
| 284 | 8 Sync list | Sync list sheet opens | 360px | PASS |  |
| 285 | 9 Handover (outgoing) | no horizontal overflow | 360px | PASS | overflow 0px |
| 286 | 9 Handover (outgoing) | guide buttons at least 40 px | 360px | PASS | ok |
| 287 | 9 Handover (outgoing) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 288 | Till buttons (existing till UI, not changed) | 9 Handover (outgoing): buttons at least 40 px | 360px | PASS | ok |
| 289 | 9 Handover (outgoing) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 290 | 9 Handover (outgoing) | Help opens topic 9 for this screen | 360px | PASS | got "Serah shift kepada PT seterusnya" |
| 291 | 9 Handover (outgoing) | topic 9 lists its 16 steps | 360px | PASS | 16 listed |
| 292 | 9 Handover (outgoing) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 293 | 9 Handover (outgoing) | help closes with its own Close button | 360px | PASS |  |
| 294 | 9 Handover (outgoing) | every DISPLAY box starts empty (4 boxes) | 360px | PASS | all blank |
| 295 | 9 Handover (outgoing) | each DISPLAY box shows a grey "target" hint | 360px | PASS | target 6 / target 6 / target 6 |
| 296 | 9 Handover (outgoing) | submit stays disabled while boxes are blank | 360px | PASS |  |
| 297 | 11 End of day | no horizontal overflow | 360px | PASS | overflow 0px |
| 298 | 11 End of day | guide buttons at least 40 px | 360px | PASS | ok |
| 299 | 11 End of day | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 300 | Till buttons (existing till UI, not changed) | 11 End of day: buttons at least 40 px | 360px | PASS | ok |
| 301 | 11 End of day | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 302 | 11 End of day | Help opens topic 11 for this screen | 360px | PASS | got "Tamat hari" |
| 303 | 11 End of day | topic 11 lists its 8 steps | 360px | PASS | 8 listed |
| 304 | 11 End of day | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 305 | 11 End of day | help closes with its own Close button | 360px | PASS |  |
| 306 | 11 End of day | every DISPLAY box starts empty (4 boxes) | 360px | PASS | all blank |
| 307 | 11 End of day | each DISPLAY box shows a grey "target" hint | 360px | PASS | target 6 / target 6 / target 6 |
| 308 | 11 End of day | submit stays disabled while boxes are blank | 360px | PASS |  |
| 309 | 1 Console and network | no console errors, failed requests or HTTP errors on the till | 360px | PASS | none |
| 310 | 2 Start shift (no shift open) | no horizontal overflow | 360px | PASS | overflow 0px |
| 311 | 2 Start shift (no shift open) | guide buttons at least 40 px | 360px | PASS | ok |
| 312 | 2 Start shift (no shift open) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 313 | Till buttons (existing till UI, not changed) | 2 Start shift (no shift open): buttons at least 40 px | 360px | PASS | ok |
| 314 | 2 Start shift (no shift open) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 315 | 2 Start shift (no shift open) | Help opens the topic list on Home | 360px | PASS |  |
| 316 | 2 Start shift (no shift open) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 317 | 2 Start shift (no shift open) | help closes with its own Close button | 360px | PASS |  |
| 318 | 2 Start shift screen | no horizontal overflow | 360px | PASS | overflow 0px |
| 319 | 2 Start shift screen | guide buttons at least 40 px | 360px | PASS | ok |
| 320 | 2 Start shift screen | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 321 | Till buttons (existing till UI, not changed) | 2 Start shift screen: buttons at least 40 px | 360px | PASS | ok |
| 322 | 2 Start shift screen | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 323 | 2 Start shift screen | Help opens topic 2 for this screen | 360px | PASS | got "Mula shift anda" |
| 324 | 2 Start shift screen | topic 2 lists its 4 steps | 360px | PASS | 4 listed |
| 325 | 2 Start shift screen | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 326 | 2 Start shift screen | help closes with its own Close button | 360px | PASS |  |
| 327 | 10 This is <name>'s shift | no horizontal overflow | 360px | PASS | overflow 0px |
| 328 | 10 This is <name>'s shift | guide buttons at least 40 px | 360px | PASS | ok |
| 329 | 10 This is <name>'s shift | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 330 | Till buttons (existing till UI, not changed) | 10 This is <name>'s shift: buttons at least 40 px | 360px | PASS | ok |
| 331 | 10 This is <name>'s shift | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 332 | 10 This is <name>'s shift | Help opens topic 10 for this screen | 360px | PASS | got ""Ini shift <nama>"" |
| 333 | 10 This is <name>'s shift | topic 10 lists its 4 steps | 360px | PASS | 4 listed |
| 334 | 10 This is <name>'s shift | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 335 | 10 This is <name>'s shift | help closes with its own Close button | 360px | PASS |  |
| 336 | 12 Test mode | orange TEST MODE banner shows | 360px | PASS |  |
| 337 | 12 Test mode (Home) | no horizontal overflow | 360px | PASS | overflow 0px |
| 338 | 12 Test mode (Home) | guide buttons at least 40 px | 360px | PASS | ok |
| 339 | 12 Test mode (Home) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 340 | Till buttons (existing till UI, not changed) | 12 Test mode (Home): buttons at least 40 px | 360px | PASS | ok |
| 341 | 12 Test mode (Home) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 58 |
| 342 | 12 Test mode (Home) | Help opens the topic list on Home | 360px | PASS |  |
| 343 | 12 Test mode (Home) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 344 | 12 Test mode (Home) | help closes with its own Close button | 360px | PASS |  |
| 345 | 12 Test mode (Sell) | no horizontal overflow | 360px | PASS | overflow 0px |
| 346 | 12 Test mode (Sell) | guide buttons at least 40 px | 360px | PASS | ok |
| 347 | 12 Test mode (Sell) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 348 | Till buttons (existing till UI, not changed) | 12 Test mode (Sell): buttons at least 40 px | 360px | PASS | ok |
| 349 | 12 Test mode (Sell) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 60 |
| 350 | 12 Test mode (Sell) | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 351 | 12 Test mode (Sell) | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 352 | 12 Test mode (Sell) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 353 | 12 Test mode (Sell) | help closes with its own Close button | 360px | PASS |  |
| 354 | 9 Handover (incoming, before sign-in) | no horizontal overflow | 360px | PASS | overflow 0px |
| 355 | 9 Handover (incoming, before sign-in) | guide buttons at least 40 px | 360px | PASS | ok |
| 356 | 9 Handover (incoming, before sign-in) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 357 | Till buttons (existing till UI, not changed) | 9 Handover (incoming, before sign-in): buttons at least 40 px | 360px | PASS | ok |
| 358 | 9 Handover (incoming, before sign-in) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 359 | 9 Handover (incoming, before sign-in) | Help opens topic 9 for this screen | 360px | PASS | got "Serah shift kepada PT seterusnya" |
| 360 | 9 Handover (incoming, before sign-in) | topic 9 lists its 16 steps | 360px | PASS | 16 listed |
| 361 | 9 Handover (incoming, before sign-in) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 362 | 9 Handover (incoming, before sign-in) | help closes with its own Close button | 360px | PASS |  |
