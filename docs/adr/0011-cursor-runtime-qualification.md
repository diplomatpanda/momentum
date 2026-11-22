# 0011 - Cursor runtime qualification (closed)

Momentum tested a pinned Cursor CLI and a Bubblewrap build in the isolated
workstation runner. Both failed the vendor sandbox preflight with exit 2.
The Bubblewrap build could not create the required Linux namespace.

The project ended Cursor activation work. The rehearsal database and private
attempt receipts preserve the three failed attempts. Cursor was never enabled
in production.
