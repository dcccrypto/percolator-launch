"""mutate.py NAME FILE : breaks the button's code (views/closing.ts) in one way; `none` leaves it. Used on the proof branch only."""
import sys
M = {
 'none': None,
 # the date is not looked at
 'date': ('now < end) throw', 'now < end - 1_000n) throw'),
 # whoever presses is not among the first
 'presser': ('mine = real.filter((h) => h.wallet.equals(a.wallet))', 'mine = real.filter((h) => h.wallet.equals(pool.cfg))'),
 # a transaction that closes nobody is sent
 'nobody': ('after !== null && after < before', 'after !== null && after <= before'),
 # the price update never goes in front
 'front': ('largest.filter((l) => l.length <= MOST_PRICED).map((l) => ({ front: proof.crank, l }))', 'largest.filter((l) => l.length <= MOST_PRICED).map((l) => ({ front: [] as TransactionInstruction[], l }))'),
 # a day after the end the largest go first, whatever side they are on
 'sides': ('now >= end + LAST_CALL ? paired(others, mine)', 'now >= end + 400n * LAST_CALL ? paired(others, mine)'),
 # only three in one transaction
 'few': ('const MOST = 7', 'const MOST = 3'),
 # each seat with the account of the one before it
 'mixed': ('seats: l.map((h) => ({ seat: h.seat, portfolio: h.portfolio }))', 'seats: l.map((h, i) => ({ seat: h.seat, portfolio: l[(i + 1) % l.length]!.portfolio }))'),
 # only the largest are tried
 'later': ('plain = next(MOST), priced = next(MOST_PRICED)', 'plain = next(MOST).slice(0, 0), priced = next(MOST_PRICED).slice(0, 0)'),
 # both sides together from the date itself on
 'early': ('now >= end + LAST_CALL ? paired', 'now >= end ? paired'),
}
name, path = sys.argv[1:3]; m = M[name]
if m:
    s = open(path).read(); assert s.count(m[0]) == 1, (name, s.count(m[0])); open(path, 'w').write(s.replace(*m))
print('closing.ts:', name)
