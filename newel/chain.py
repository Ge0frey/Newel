"""Everything Newel does on Bittensor: fingerprints, the list of miners, and weights."""

import contextlib
import datetime as dt

from . import net  # noqa: F401 - forces IPv4 before the SDK opens a connection

BLOCK_S = 12


class ChainError(Exception):
    pass


class Chain:
    def __init__(self, network, netuid):
        import bittensor as bt

        self.bt, self.netuid = bt, int(netuid)
        self.client = bt.Subtensor(network)

    def close(self):
        self.client.close()

    def _view(self, block):
        return self.client if block is None else self.client.at(block)

    @contextlib.contextmanager
    def _kept(self, block):
        """Nodes throw old blocks away. Say so, instead of failing somewhere inside the SDK."""
        try:
            yield
        except self.bt.result.ChainError as e:
            if "State discarded" not in str(e):
                raise
            raise ChainError(f"this node no longer keeps block {block}; an archive node does") from e

    def head(self):
        return self.client.block

    def time_of(self, block):
        return self.client.timestamp(block).astimezone(dt.UTC)

    def block_after(self, when):
        """The first block made at or after a moment. Starts from a guess, then walks: blocks are 12 s apart, but
        the chain sometimes skips one."""
        block = head = self.head()
        for _ in range(12):
            off = int((self.time_of(block) - when).total_seconds() // BLOCK_S)
            if off == 0:
                break
            block = min(head, max(1, block - off))
        while block > 1 and self.time_of(block - 1) >= when:
            block -= 1
        while self.time_of(block) < when:
            if block >= head:
                raise ChainError("the chain hasn't reached that moment")
            block += 1
        return block

    def hotkeys(self, block=None):
        """{hotkey: uid} of everyone registered on the subnet."""
        return {n.hotkey: n.uid for n in self._view(block).neurons.neurons(self.netuid)}

    def _done(self, result, what):
        if not result.success:
            raise ChainError(f"{what}: {result.message}")
        return result

    def post(self, wallet, text):
        """Put a short text on the chain under a hotkey. It replaces that hotkey's last one."""
        info = {"fields": [[{f"Raw{len(text)}": text.encode()}]]}
        call = self.bt.calls.Commitments.set_commitment(netuid=self.netuid, info=info)
        return self._done(self.client.submit_call(call, wallet, signer="hotkey"), "the fingerprint wasn't accepted")

    def posted(self, hotkey, block=None):
        """(text, the block it was written in) that a hotkey had on the chain at a block, or None."""
        with self._kept(block):
            found = self._view(block).identity.commitment(self.netuid, hotkey)
        return (found.data, found.block) if found else None

    def set_weights(self, wallet, shares):
        uids = self.hotkeys()
        missing = set(shares) - set(uids)
        if missing:
            raise ChainError(f"not registered: {', '.join(sorted(missing))}")
        intent = self.bt.SetWeights(netuid=self.netuid, weights={uids[k]: v for k, v in shares.items()})
        try:
            return self._done(self.client.execute(intent, wallet), "the weights weren't accepted")
        except self.bt.result.ChainError as e:  # such as: a new validator has to wait 100 blocks
            raise ChainError(f"the weights weren't sent: {e}") from e

    def weights(self, validator, block=None):
        """{hotkey: share} the chain holds for a validator."""
        with self._kept(block):
            uids = self.hotkeys(block)
            row = self._view(block).weights.weights(self.netuid).get(uids[validator], {})
        names = {uid: k for k, uid in uids.items()}
        return {names[uid]: share for uid, share in row.items()}
