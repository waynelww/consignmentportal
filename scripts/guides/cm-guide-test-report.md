# Central Market till guide: test results

Run 2026-12-15T07:56:25.134Z against http://localhost:3101. Viewports: 390px, 360px.
Result: 344 PASS, 6 FAIL.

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
| 50 | Till buttons (existing till UI, not changed) | 3 Sell: buttons at least 40 px | 390px | FAIL | All 47x36; Ankle 68x36; Half 57x36; Crew 65x36; No Show 90x36; Kids 60x36 |
| 51 | 3 Sell | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 12 |
| 52 | 3 Sell | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 53 | 3 Sell | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 54 | 3 Sell | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 55 | 3 Sell | help closes with its own Close button | 390px | PASS |  |
| 56 | 3 Cart | no horizontal overflow | 390px | PASS | overflow 0px |
| 57 | 3 Cart | guide buttons at least 40 px | 390px | PASS | ok |
| 58 | 3 Cart | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 59 | Till buttons (existing till UI, not changed) | 3 Cart: buttons at least 40 px | 390px | FAIL | All 47x36; Ankle 68x36; Half 57x36; Crew 65x36; No Show 90x36; Kids 60x36 |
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
| 113 | 11 End of day | no horizontal overflow | 390px | PASS | overflow 0px |
| 114 | 11 End of day | guide buttons at least 40 px | 390px | PASS | ok |
| 115 | 11 End of day | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 116 | Till buttons (existing till UI, not changed) | 11 End of day: buttons at least 40 px | 390px | PASS | ok |
| 117 | 11 End of day | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 118 | 11 End of day | Help opens topic 11 for this screen | 390px | PASS | got "Tamat hari" |
| 119 | 11 End of day | topic 11 lists its 8 steps | 390px | PASS | 8 listed |
| 120 | 11 End of day | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 121 | 11 End of day | help closes with its own Close button | 390px | PASS |  |
| 122 | 1 Console and network | no console errors, failed requests or HTTP errors on the till | 390px | PASS | none |
| 123 | 2 Start shift (no shift open) | no horizontal overflow | 390px | PASS | overflow 0px |
| 124 | 2 Start shift (no shift open) | guide buttons at least 40 px | 390px | PASS | ok |
| 125 | 2 Start shift (no shift open) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 126 | Till buttons (existing till UI, not changed) | 2 Start shift (no shift open): buttons at least 40 px | 390px | PASS | ok |
| 127 | 2 Start shift (no shift open) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 128 | 2 Start shift (no shift open) | Help opens the topic list on Home | 390px | PASS |  |
| 129 | 2 Start shift (no shift open) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 130 | 2 Start shift (no shift open) | help closes with its own Close button | 390px | PASS |  |
| 131 | 2 Start shift screen | no horizontal overflow | 390px | PASS | overflow 0px |
| 132 | 2 Start shift screen | guide buttons at least 40 px | 390px | PASS | ok |
| 133 | 2 Start shift screen | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 134 | Till buttons (existing till UI, not changed) | 2 Start shift screen: buttons at least 40 px | 390px | PASS | ok |
| 135 | 2 Start shift screen | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 136 | 2 Start shift screen | Help opens topic 2 for this screen | 390px | PASS | got "Mula shift anda" |
| 137 | 2 Start shift screen | topic 2 lists its 4 steps | 390px | PASS | 4 listed |
| 138 | 2 Start shift screen | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 139 | 2 Start shift screen | help closes with its own Close button | 390px | PASS |  |
| 140 | 10 This is <name>'s shift | no horizontal overflow | 390px | PASS | overflow 0px |
| 141 | 10 This is <name>'s shift | guide buttons at least 40 px | 390px | PASS | ok |
| 142 | 10 This is <name>'s shift | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 143 | Till buttons (existing till UI, not changed) | 10 This is <name>'s shift: buttons at least 40 px | 390px | PASS | ok |
| 144 | 10 This is <name>'s shift | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 10 |
| 145 | 10 This is <name>'s shift | Help opens topic 10 for this screen | 390px | PASS | got ""Ini shift <nama>"" |
| 146 | 10 This is <name>'s shift | topic 10 lists its 4 steps | 390px | PASS | 4 listed |
| 147 | 10 This is <name>'s shift | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 148 | 10 This is <name>'s shift | help closes with its own Close button | 390px | PASS |  |
| 149 | 12 Test mode | orange TEST MODE banner shows | 390px | PASS |  |
| 150 | 12 Test mode (Home) | no horizontal overflow | 390px | PASS | overflow 0px |
| 151 | 12 Test mode (Home) | guide buttons at least 40 px | 390px | PASS | ok |
| 152 | 12 Test mode (Home) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 153 | Till buttons (existing till UI, not changed) | 12 Test mode (Home): buttons at least 40 px | 390px | PASS | ok |
| 154 | 12 Test mode (Home) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 58 |
| 155 | 12 Test mode (Home) | Help opens the topic list on Home | 390px | PASS |  |
| 156 | 12 Test mode (Home) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 157 | 12 Test mode (Home) | help closes with its own Close button | 390px | PASS |  |
| 158 | 12 Test mode (Sell) | no horizontal overflow | 390px | PASS | overflow 0px |
| 159 | 12 Test mode (Sell) | guide buttons at least 40 px | 390px | PASS | ok |
| 160 | 12 Test mode (Sell) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 161 | Till buttons (existing till UI, not changed) | 12 Test mode (Sell): buttons at least 40 px | 390px | FAIL | All 47x36; Ankle 68x36; Half 57x36; Crew 65x36; No Show 90x36; Kids 60x36 |
| 162 | 12 Test mode (Sell) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 60 |
| 163 | 12 Test mode (Sell) | Help opens topic 3 for this screen | 390px | PASS | got "Jual" |
| 164 | 12 Test mode (Sell) | topic 3 lists its 15 steps | 390px | PASS | 15 listed |
| 165 | 12 Test mode (Sell) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 166 | 12 Test mode (Sell) | help closes with its own Close button | 390px | PASS |  |
| 167 | 9 Handover (incoming, before sign-in) | no horizontal overflow | 390px | PASS | overflow 0px |
| 168 | 9 Handover (incoming, before sign-in) | guide buttons at least 40 px | 390px | PASS | ok |
| 169 | 9 Handover (incoming, before sign-in) | guide closed: no guide control covers a till button | 390px | PASS | ok |
| 170 | Till buttons (existing till UI, not changed) | 9 Handover (incoming, before sign-in): buttons at least 40 px | 390px | PASS | ok |
| 171 | 9 Handover (incoming, before sign-in) | Help (?) button in the top bar, 40 px | 390px | PASS | 40x40 at y 8 |
| 172 | 9 Handover (incoming, before sign-in) | Help opens topic 9 for this screen | 390px | PASS | got "Serah shift kepada PT seterusnya" |
| 173 | 9 Handover (incoming, before sign-in) | topic 9 lists its 16 steps | 390px | PASS | 16 listed |
| 174 | 9 Handover (incoming, before sign-in) | help sheet: no overflow, buttons 40 px | 390px | PASS | dialog overflow 0px; small: none |
| 175 | 9 Handover (incoming, before sign-in) | help closes with its own Close button | 390px | PASS |  |
| 176 | 1 Sign-in screen | no horizontal overflow | 360px | PASS | overflow 0px |
| 177 | 1 Sign-in screen | guide buttons at least 40 px | 360px | PASS | ok |
| 178 | 1 Sign-in screen | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 179 | Till buttons (existing till UI, not changed) | 1 Sign-in screen: buttons at least 40 px | 360px | PASS | ok |
| 180 | 1 Sign-in screen | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 181 | 1 Sign-in screen | Help opens topic 1 for this screen | 360px | PASS | got "Log masuk dengan PIN anda" |
| 182 | 1 Sign-in screen | topic 1 lists its 4 steps | 360px | PASS | 4 listed |
| 183 | 1 Sign-in screen | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 184 | 1 Sign-in screen | help closes with its own Close button | 360px | PASS |  |
| 185 | 1 Sign-in screen | EN switch changes the guide text | 360px | PASS |  |
| 186 | 1 Sign-in screen | BM switch changes the guide text back | 360px | PASS |  |
| 187 | 1 Sign-in screen | language choice is remembered after reload | 360px | PASS |  |
| 188 | 1 Topics | open topic 1 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 189 | 1 Topics | open topic 2 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 190 | 1 Topics | open topic 3 (15 steps, pictures load) | 360px | PASS | 15 steps, 15/15 pictures |
| 191 | 1 Topics | open topic 4 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 192 | 1 Topics | open topic 5 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 193 | 1 Topics | open topic 6 (7 steps, pictures load) | 360px | PASS | 7 steps, 7/7 pictures |
| 194 | 1 Topics | open topic 7 (6 steps, pictures load) | 360px | PASS | 6 steps, 6/6 pictures |
| 195 | 1 Topics | open topic 8 (6 steps, pictures load) | 360px | PASS | 6 steps, 6/6 pictures |
| 196 | 1 Topics | open topic 9 (16 steps, pictures load) | 360px | PASS | 16 steps, 16/16 pictures |
| 197 | 1 Topics | open topic 10 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 198 | 1 Topics | open topic 11 (8 steps, pictures load) | 360px | PASS | 8 steps, 8/8 pictures |
| 199 | 1 Topics | open topic 12 (4 steps, pictures load) | 360px | PASS | 4 steps, 4/4 pictures |
| 200 | 1 Walkthrough | walkthrough card 1 shows "Log masuk" | 360px | PASS | got "Log masuk" |
| 201 | 1 Walkthrough | walkthrough card 2 shows "Mula shift" | 360px | PASS | got "Mula shift" |
| 202 | 1 Walkthrough | walkthrough card 3 shows "Jual" | 360px | PASS | got "Jual" |
| 203 | 1 Walkthrough | walkthrough card 4 shows "Serah shift" | 360px | PASS | got "Serah shift" |
| 204 | 1 Walkthrough | walkthrough card 5 shows "Tamat hari" | 360px | PASS | got "Tamat hari" |
| 205 | 1 Walkthrough | walkthrough: Next to the end, then Done closes it | 360px | PASS |  |
| 206 | 1 Walkthrough | walkthrough reopens from Help and Skip closes it | 360px | PASS |  |
| 207 | 1 First sign-in | walkthrough opens by itself on the first sign-in | 360px | PASS | got "Log masuk" |
| 208 | 1 First sign-in | Skip mid-way closes the walkthrough | 360px | PASS |  |
| 209 | 1 First sign-in | walkthrough does not come back after it was seen | 360px | PASS |  |
| 210 | 1 Console and network | no console errors, failed requests or HTTP errors on the sign-in flow | 360px | PASS | none |
| 211 | 2 Home (owner) | no horizontal overflow | 360px | PASS | overflow 0px |
| 212 | 2 Home (owner) | guide buttons at least 40 px | 360px | PASS | ok |
| 213 | 2 Home (owner) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 214 | Till buttons (existing till UI, not changed) | 2 Home (owner): buttons at least 40 px | 360px | PASS | ok |
| 215 | 2 Home (owner) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 216 | 2 Home (owner) | Help opens the topic list on Home | 360px | PASS |  |
| 217 | 2 Home (owner) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 218 | 2 Home (owner) | help closes with its own Close button | 360px | PASS |  |
| 219 | 2 Home (owner) | EN switch changes the guide text | 360px | PASS |  |
| 220 | 2 Home (owner) | BM switch changes the guide text back | 360px | PASS |  |
| 221 | 2 Home (owner) | language choice is remembered after reload | 360px | PASS |  |
| 222 | 3 Sell | no horizontal overflow | 360px | PASS | overflow 0px |
| 223 | 3 Sell | guide buttons at least 40 px | 360px | PASS | ok |
| 224 | 3 Sell | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 225 | Till buttons (existing till UI, not changed) | 3 Sell: buttons at least 40 px | 360px | FAIL | All 47x36; Ankle 68x36; Half 57x36; Crew 65x36; No Show 90x36; Kids 60x36 |
| 226 | 3 Sell | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 12 |
| 227 | 3 Sell | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 228 | 3 Sell | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 229 | 3 Sell | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 230 | 3 Sell | help closes with its own Close button | 360px | PASS |  |
| 231 | 3 Cart | no horizontal overflow | 360px | PASS | overflow 0px |
| 232 | 3 Cart | guide buttons at least 40 px | 360px | PASS | ok |
| 233 | 3 Cart | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 234 | Till buttons (existing till UI, not changed) | 3 Cart: buttons at least 40 px | 360px | FAIL | All 47x36; Ankle 68x36; Half 57x36; Crew 65x36; No Show 90x36; Kids 60x36 |
| 235 | 3 Cart | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 236 | 3 Cart | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 237 | 3 Cart | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 238 | 3 Cart | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 239 | 3 Cart | help closes with its own Close button | 360px | PASS |  |
| 240 | 3 Payment | payment sheet opens | 360px | PASS |  |
| 241 | 3 Payment | complete a cash sale (mock accepts) | 360px | PASS |  |
| 242 | 5 Refill | no horizontal overflow | 360px | PASS | overflow 0px |
| 243 | 5 Refill | guide buttons at least 40 px | 360px | PASS | ok |
| 244 | 5 Refill | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 245 | Till buttons (existing till UI, not changed) | 5 Refill: buttons at least 40 px | 360px | PASS | ok |
| 246 | 5 Refill | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 247 | 5 Refill | Help opens topic 5 for this screen | 360px | PASS | got "Isi semula display" |
| 248 | 5 Refill | topic 5 lists its 4 steps | 360px | PASS | 4 listed |
| 249 | 5 Refill | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 250 | 5 Refill | help closes with its own Close button | 360px | PASS |  |
| 251 | 4 Void | no horizontal overflow | 360px | PASS | overflow 0px |
| 252 | 4 Void | guide buttons at least 40 px | 360px | PASS | ok |
| 253 | 4 Void | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 254 | Till buttons (existing till UI, not changed) | 4 Void: buttons at least 40 px | 360px | PASS | ok |
| 255 | 4 Void | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 256 | 4 Void | Help opens topic 4 for this screen | 360px | PASS | got "Batalkan jualan (Void)" |
| 257 | 4 Void | topic 4 lists its 4 steps | 360px | PASS | 4 listed |
| 258 | 4 Void | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 259 | 4 Void | help closes with its own Close button | 360px | PASS |  |
| 260 | 6 Damaged sock | no horizontal overflow | 360px | PASS | overflow 0px |
| 261 | 6 Damaged sock | guide buttons at least 40 px | 360px | PASS | ok |
| 262 | 6 Damaged sock | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 263 | Till buttons (existing till UI, not changed) | 6 Damaged sock: buttons at least 40 px | 360px | PASS | ok |
| 264 | 6 Damaged sock | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 265 | 6 Damaged sock | Help opens topic 6 for this screen | 360px | PASS | got "Sock rosak" |
| 266 | 6 Damaged sock | topic 6 lists its 7 steps | 360px | PASS | 7 listed |
| 267 | 6 Damaged sock | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 268 | 6 Damaged sock | help closes with its own Close button | 360px | PASS |  |
| 269 | 7 Online exchange | no horizontal overflow | 360px | PASS | overflow 0px |
| 270 | 7 Online exchange | guide buttons at least 40 px | 360px | PASS | ok |
| 271 | 7 Online exchange | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 272 | Till buttons (existing till UI, not changed) | 7 Online exchange: buttons at least 40 px | 360px | PASS | ok |
| 273 | 7 Online exchange | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 274 | 7 Online exchange | Help opens topic 7 for this screen | 360px | PASS | got "Pertukaran online" |
| 275 | 7 Online exchange | topic 7 lists its 6 steps | 360px | PASS | 6 listed |
| 276 | 7 Online exchange | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 277 | 7 Online exchange | help closes with its own Close button | 360px | PASS |  |
| 278 | 8 Sync list | Sync list sheet opens | 360px | PASS |  |
| 279 | 9 Handover (outgoing) | no horizontal overflow | 360px | PASS | overflow 0px |
| 280 | 9 Handover (outgoing) | guide buttons at least 40 px | 360px | PASS | ok |
| 281 | 9 Handover (outgoing) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 282 | Till buttons (existing till UI, not changed) | 9 Handover (outgoing): buttons at least 40 px | 360px | PASS | ok |
| 283 | 9 Handover (outgoing) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 284 | 9 Handover (outgoing) | Help opens topic 9 for this screen | 360px | PASS | got "Serah shift kepada PT seterusnya" |
| 285 | 9 Handover (outgoing) | topic 9 lists its 16 steps | 360px | PASS | 16 listed |
| 286 | 9 Handover (outgoing) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 287 | 9 Handover (outgoing) | help closes with its own Close button | 360px | PASS |  |
| 288 | 11 End of day | no horizontal overflow | 360px | PASS | overflow 0px |
| 289 | 11 End of day | guide buttons at least 40 px | 360px | PASS | ok |
| 290 | 11 End of day | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 291 | Till buttons (existing till UI, not changed) | 11 End of day: buttons at least 40 px | 360px | PASS | ok |
| 292 | 11 End of day | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 293 | 11 End of day | Help opens topic 11 for this screen | 360px | PASS | got "Tamat hari" |
| 294 | 11 End of day | topic 11 lists its 8 steps | 360px | PASS | 8 listed |
| 295 | 11 End of day | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 296 | 11 End of day | help closes with its own Close button | 360px | PASS |  |
| 297 | 1 Console and network | no console errors, failed requests or HTTP errors on the till | 360px | PASS | none |
| 298 | 2 Start shift (no shift open) | no horizontal overflow | 360px | PASS | overflow 0px |
| 299 | 2 Start shift (no shift open) | guide buttons at least 40 px | 360px | PASS | ok |
| 300 | 2 Start shift (no shift open) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 301 | Till buttons (existing till UI, not changed) | 2 Start shift (no shift open): buttons at least 40 px | 360px | PASS | ok |
| 302 | 2 Start shift (no shift open) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 303 | 2 Start shift (no shift open) | Help opens the topic list on Home | 360px | PASS |  |
| 304 | 2 Start shift (no shift open) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 305 | 2 Start shift (no shift open) | help closes with its own Close button | 360px | PASS |  |
| 306 | 2 Start shift screen | no horizontal overflow | 360px | PASS | overflow 0px |
| 307 | 2 Start shift screen | guide buttons at least 40 px | 360px | PASS | ok |
| 308 | 2 Start shift screen | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 309 | Till buttons (existing till UI, not changed) | 2 Start shift screen: buttons at least 40 px | 360px | PASS | ok |
| 310 | 2 Start shift screen | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 311 | 2 Start shift screen | Help opens topic 2 for this screen | 360px | PASS | got "Mula shift anda" |
| 312 | 2 Start shift screen | topic 2 lists its 4 steps | 360px | PASS | 4 listed |
| 313 | 2 Start shift screen | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 314 | 2 Start shift screen | help closes with its own Close button | 360px | PASS |  |
| 315 | 10 This is <name>'s shift | no horizontal overflow | 360px | PASS | overflow 0px |
| 316 | 10 This is <name>'s shift | guide buttons at least 40 px | 360px | PASS | ok |
| 317 | 10 This is <name>'s shift | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 318 | Till buttons (existing till UI, not changed) | 10 This is <name>'s shift: buttons at least 40 px | 360px | PASS | ok |
| 319 | 10 This is <name>'s shift | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 10 |
| 320 | 10 This is <name>'s shift | Help opens topic 10 for this screen | 360px | PASS | got ""Ini shift <nama>"" |
| 321 | 10 This is <name>'s shift | topic 10 lists its 4 steps | 360px | PASS | 4 listed |
| 322 | 10 This is <name>'s shift | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 323 | 10 This is <name>'s shift | help closes with its own Close button | 360px | PASS |  |
| 324 | 12 Test mode | orange TEST MODE banner shows | 360px | PASS |  |
| 325 | 12 Test mode (Home) | no horizontal overflow | 360px | PASS | overflow 0px |
| 326 | 12 Test mode (Home) | guide buttons at least 40 px | 360px | PASS | ok |
| 327 | 12 Test mode (Home) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 328 | Till buttons (existing till UI, not changed) | 12 Test mode (Home): buttons at least 40 px | 360px | PASS | ok |
| 329 | 12 Test mode (Home) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 58 |
| 330 | 12 Test mode (Home) | Help opens the topic list on Home | 360px | PASS |  |
| 331 | 12 Test mode (Home) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 332 | 12 Test mode (Home) | help closes with its own Close button | 360px | PASS |  |
| 333 | 12 Test mode (Sell) | no horizontal overflow | 360px | PASS | overflow 0px |
| 334 | 12 Test mode (Sell) | guide buttons at least 40 px | 360px | PASS | ok |
| 335 | 12 Test mode (Sell) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 336 | Till buttons (existing till UI, not changed) | 12 Test mode (Sell): buttons at least 40 px | 360px | FAIL | All 47x36; Ankle 68x36; Half 57x36; Crew 65x36; No Show 90x36; Kids 60x36 |
| 337 | 12 Test mode (Sell) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 60 |
| 338 | 12 Test mode (Sell) | Help opens topic 3 for this screen | 360px | PASS | got "Jual" |
| 339 | 12 Test mode (Sell) | topic 3 lists its 15 steps | 360px | PASS | 15 listed |
| 340 | 12 Test mode (Sell) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 341 | 12 Test mode (Sell) | help closes with its own Close button | 360px | PASS |  |
| 342 | 9 Handover (incoming, before sign-in) | no horizontal overflow | 360px | PASS | overflow 0px |
| 343 | 9 Handover (incoming, before sign-in) | guide buttons at least 40 px | 360px | PASS | ok |
| 344 | 9 Handover (incoming, before sign-in) | guide closed: no guide control covers a till button | 360px | PASS | ok |
| 345 | Till buttons (existing till UI, not changed) | 9 Handover (incoming, before sign-in): buttons at least 40 px | 360px | PASS | ok |
| 346 | 9 Handover (incoming, before sign-in) | Help (?) button in the top bar, 40 px | 360px | PASS | 40x40 at y 8 |
| 347 | 9 Handover (incoming, before sign-in) | Help opens topic 9 for this screen | 360px | PASS | got "Serah shift kepada PT seterusnya" |
| 348 | 9 Handover (incoming, before sign-in) | topic 9 lists its 16 steps | 360px | PASS | 16 listed |
| 349 | 9 Handover (incoming, before sign-in) | help sheet: no overflow, buttons 40 px | 360px | PASS | dialog overflow 0px; small: none |
| 350 | 9 Handover (incoming, before sign-in) | help closes with its own Close button | 360px | PASS |  |
