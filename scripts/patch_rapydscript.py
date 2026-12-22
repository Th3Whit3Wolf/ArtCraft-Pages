#!/usr/bin/env python3
"""Fix Python operator precedence in Wanim's RapydScript compiler (rapydscript.js).

RapydScript parses `-x ** 2` as `(-x) ** 2` and `2 ** 3 ** 2` as `(2 ** 3) ** 2`;
Python means `-(x ** 2)` and `2 ** (3 ** 2)`. Wrong signs in formulas like
`np.exp(-x ** 2)` are easy to miss, so this patches the built compiler.
The parser source sits inside a JS string in rapydscript.js, hence the \\" quotes.
Prints a warning and changes nothing if the code isn't as expected.
"""
import sys

path = sys.argv[1]
s = open(path, encoding="utf-8").read()
fixes = [
    ('expr = await maybe_unary(allow_calls);',
     'expr = await maybe_unary(allow_calls); if ((start.value === \\"-\\" || start.value === \\"+\\" || start.value === \\"~\\")'
     ' && is_(\\"operator\\", \\"**\\")) { expr = await expr_op(expr, PRECEDENCE[\\"**\\"] - 1, false); }'),
    ('right = await expr_op(await maybe_unary(true), prec, no_in);',
     'right = await expr_op(await maybe_unary(true), op === \\"**\\" ? prec - 1 : prec, no_in);'),
]
if "PRECEDENCE[\\\"**\\\"] - 1" in s:
    print("RapydScript: ** precedence already fixed")
    sys.exit(0)
if any(s.count(old) != 1 for old, _ in fixes):
    print("warning: RapydScript changed upstream; ** precedence fix not applied")
    sys.exit(0)
for old, new in fixes:
    s = s.replace(old, new)
open(path, "w", encoding="utf-8").write(s)
print("RapydScript: fixed ** precedence (-x ** 2, 2 ** 3 ** 2)")
