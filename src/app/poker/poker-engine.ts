import { Deck, cardToString } from './deck';
import { evaluateHand } from './hand-evaluator';
import {
  Card, EventKind, GameConfig, LegalActions, LogEntry, Player, PlayerAction, Pot, Street, Winner,
} from './models';

export interface EngineSnapshot {
  config: GameConfig;
  players: Player[];
  board: Card[];
  street: Street;
  dealerIndex: number;
  smallBlindIndex: number;
  bigBlindIndex: number;
  currentIndex: number;
  currentBet: number;
  minRaise: number;
  pots: Pot[];
  winners: Winner[];
  handNumber: number;
  log: LogEntry[];
  logId: number;
  deck: Card[];
  leaving: string[];
  aggression: number;
  runOutFrom?: number;
}

/**
 * Pure, framework-agnostic No-Limit Texas Hold'em engine.
 * Can run in the browser (local play) or on a Node server (multiplayer).
 */
export class PokerEngine {
  players: Player[] = [];
  board: Card[] = [];
  street: Street = 'waiting';
  dealerIndex = -1;
  smallBlindIndex = -1;
  bigBlindIndex = -1;
  currentIndex = -1;
  currentBet = 0;
  minRaise = 0;
  pots: Pot[] = [];
  winners: Winner[] = [];
  handNumber = 0;
  log: LogEntry[] = [];
  /**
   * When everyone folds, the rest of the board is still dealt so the table can see what would
   * have come. This is how many cards were really out when the hand was won (-1 = normal hand).
   * It never changes who won.
   */
  runOutFrom = -1;

  private deck = new Deck();
  private logId = 0;
  private leaving = new Set<string>();
  /** Bets/raises this street (the big blind counts as the opening bet preflop). */
  private aggression = 0;

  constructor(public config: GameConfig) {}

  // ------------------------------------------------------------ save/restore

  /** Everything needed to continue this table later, mid-hand, exactly where it was. */
  toSnapshot(): EngineSnapshot {
    return structuredClone({
      config: this.config,
      players: this.players,
      board: this.board,
      street: this.street,
      dealerIndex: this.dealerIndex,
      smallBlindIndex: this.smallBlindIndex,
      bigBlindIndex: this.bigBlindIndex,
      currentIndex: this.currentIndex,
      currentBet: this.currentBet,
      minRaise: this.minRaise,
      pots: this.pots,
      winners: this.winners,
      handNumber: this.handNumber,
      log: this.log,
      logId: this.logId,
      deck: this.deck.snapshot(),
      leaving: [...this.leaving],
      aggression: this.aggression,
      runOutFrom: this.runOutFrom,
    });
  }

  static fromSnapshot(snap: EngineSnapshot): PokerEngine {
    const e = new PokerEngine({ ...snap.config });
    const s = structuredClone(snap);
    e.players = s.players;
    e.board = s.board;
    e.street = s.street;
    e.dealerIndex = s.dealerIndex;
    e.smallBlindIndex = s.smallBlindIndex;
    e.bigBlindIndex = s.bigBlindIndex;
    e.currentIndex = s.currentIndex;
    e.currentBet = s.currentBet;
    e.minRaise = s.minRaise;
    e.pots = s.pots;
    e.winners = s.winners;
    e.handNumber = s.handNumber;
    e.log = s.log;
    e.logId = s.logId;
    e.deck.restore(s.deck);
    e.leaving = new Set(s.leaving);
    e.aggression = s.aggression;
    e.runOutFrom = s.runOutFrom ?? -1;
    return e;
  }

  // ---------------------------------------------------------------- seating

  addPlayer(p: Pick<Player, 'id' | 'name' | 'avatar'>, chips = this.config.startingChips, preferredSeat?: number): Player {
    // Stood up (or left) during this hand and sat straight back down: keep the same seat and
    // chips instead of adding them twice (both copies would be removed when the hand ends).
    const existing = this.find(p.id);
    if (existing) {
      this.leaving.delete(p.id);
      existing.name = p.name;
      existing.avatar = p.avatar;
      existing.sittingOut = existing.chips === 0;
      return existing;
    }
    const taken = new Set(this.players.map(x => x.seat));
    let seat = 0;
    if (preferredSeat !== undefined && preferredSeat >= 0 && preferredSeat < 10 && !taken.has(preferredSeat)) seat = preferredSeat;
    else while (taken.has(seat)) seat++;
    const player: Player = {
      ...p, seat, chips, holeCards: [], bet: 0, totalCommitted: 0,
      folded: true, allIn: false, hasActed: false, sittingOut: false,
    };
    // Joining mid-hand is safe: the newcomer sits folded until the next deal.
    this.mutateSeating(() => {
      this.players.push(player);
      this.players.sort((a, b) => a.seat - b.seat);
    });
    return player;
  }

  /** Change the players array while keeping dealer/blind/turn pointers on the same people. */
  private mutateSeating(change: () => void): void {
    const ids = [this.dealerIndex, this.smallBlindIndex, this.bigBlindIndex, this.currentIndex]
      .map(i => (i >= 0 ? this.players[i]?.id : undefined));
    const dealerSeat = this.players[this.dealerIndex]?.seat ?? -1;
    change();
    const idx = (id?: string) => (id ? this.players.findIndex(p => p.id === id) : -1);
    [this.dealerIndex, this.smallBlindIndex, this.bigBlindIndex, this.currentIndex] = ids.map(idx);
    if (this.dealerIndex === -1 && dealerSeat >= 0) {
      // Dealer left: point at the seat just before theirs so the button still moves correctly.
      const before = this.players.filter(p => p.seat < dealerSeat);
      this.dealerIndex = before.length ? before.length - 1 : this.players.length - 1;
    }
  }

  removePlayer(id: string): void {
    const p = this.find(id);
    if (!p) return;
    if (this.isHandInProgress) {
      // Fold them out of the current hand; remove at end of hand.
      p.sittingOut = true;
      this.leaving.add(id);
      if (!p.folded && this.currentPlayer?.id === id) {
        this.act(id, { type: 'fold' });
      } else if (!p.folded) {
        p.folded = true;
        p.lastAction = 'Left';
        const live = this.players.filter(x => !x.folded);
        if (live.length === 1) this.awardUncontested(live[0]);
        else if (this.findNextToAct(this.currentIndex) === -1) this.endBettingRound();
      }
    } else {
      this.mutateSeating(() => (this.players = this.players.filter(x => x.id !== id)));
    }
  }

  /**
   * Abort any hand in progress and give everyone a fresh stack (admin "reset & restart").
   * Players who were leaving are removed; the button starts over.
   */
  resetTable(config: GameConfig): void {
    this.config = { ...config };
    this.players = this.players.filter(p => !this.leaving.has(p.id));
    this.leaving.clear();
    for (const p of this.players) {
      Object.assign(p, {
        chips: config.startingChips, holeCards: [], bet: 0, totalCommitted: 0,
        folded: true, allIn: false, hasActed: false, sittingOut: false, lastAction: undefined,
      });
    }
    this.board = [];
    this.pots = [];
    this.winners = [];
    this.street = 'waiting';
    this.dealerIndex = this.smallBlindIndex = this.bigBlindIndex = this.currentIndex = -1;
    this.currentBet = 0;
    this.minRaise = config.bigBlind;
    this.handNumber = 0;
    this.runOutFrom = -1;
    this.addLog(`— Table reset: everyone has $${config.startingChips}, blinds $${config.smallBlind}/$${config.bigBlind} —`);
  }

  /** Is this player holding cards in the hand being played right now? */
  isInLiveHand(id: string): boolean {
    const p = this.find(id);
    return !!p && this.isHandInProgress && p.holeCards.length > 0 && !p.folded;
  }

  /**
   * Add a buy-in to a player's stack: a rebuy after busting or a top-up. Allowed any time
   * they aren't playing a live hand (they join the next deal). Returns the amount added.
   */
  buyIn(id: string, amount = this.config.startingChips): number {
    const p = this.find(id);
    if (!p || amount <= 0 || this.leaving.has(id) || this.isInLiveHand(id)) return 0;
    p.chips += amount;
    p.sittingOut = false;
    this.addLog(`${p.name} buys in for $${amount} (now $${p.chips})`);
    return amount;
  }

  /** Old name: rebuy after busting. */
  rebuy(id: string): void {
    if (this.find(id)?.chips === 0) this.buyIn(id);
  }

  // --------------------------------------------------------------- getters

  get isHandInProgress(): boolean {
    return this.street !== 'waiting' && this.street !== 'showdown';
  }

  get currentPlayer(): Player | undefined {
    return this.currentIndex >= 0 ? this.players[this.currentIndex] : undefined;
  }

  /** Chips already gathered into the middle (excludes bets in front of players). */
  get collectedPot(): number {
    return this.players.reduce((s, p) => s + p.totalCommitted - p.bet, 0);
  }

  get totalPot(): number {
    return this.players.reduce((s, p) => s + p.totalCommitted, 0);
  }

  find(id: string): Player | undefined {
    return this.players.find(p => p.id === id);
  }

  canStartHand(): boolean {
    return !this.isHandInProgress && this.players.filter(p => p.chips > 0 && !p.sittingOut && !this.leaving.has(p.id)).length >= 2;
  }

  // ------------------------------------------------------------ hand flow

  startHand(): void {
    if (!this.canStartHand()) throw new Error('Not enough players');

    // Drop players who left mid-hand, mark busted ones as sitting out.
    this.mutateSeating(() => (this.players = this.players.filter(p => !this.leaving.has(p.id))));
    this.leaving.clear();
    for (const p of this.players) {
      p.holeCards = [];
      p.bet = 0;
      p.totalCommitted = 0;
      p.allIn = false;
      p.hasActed = false;
      p.lastAction = undefined;
      if (p.chips === 0) p.sittingOut = true;
      p.folded = p.sittingOut;
    }

    this.handNumber++;
    this.board = [];
    this.pots = [];
    this.winners = [];
    this.runOutFrom = -1;
    this.deck.reset();
    this.addLog(`— Hand #${this.handNumber} —`, 'deal');
    this.aggression = 1;

    this.dealerIndex = this.nextActiveIndex(this.dealerIndex);
    const active = this.players.filter(p => !p.folded);

    if (active.length === 2) {
      // Heads-up: dealer posts small blind and acts first preflop.
      this.smallBlindIndex = this.dealerIndex;
      this.bigBlindIndex = this.nextActiveIndex(this.dealerIndex);
    } else {
      this.smallBlindIndex = this.nextActiveIndex(this.dealerIndex);
      this.bigBlindIndex = this.nextActiveIndex(this.smallBlindIndex);
    }

    // Deal two cards each, starting left of the dealer.
    for (let round = 0; round < 2; round++) {
      let i = this.dealerIndex;
      for (let n = 0; n < active.length; n++) {
        i = this.nextActiveIndex(i);
        this.players[i].holeCards.push(this.deck.deal());
      }
    }

    this.street = 'preflop';
    this.postBlind(this.players[this.smallBlindIndex], this.config.smallBlind, 'SB');
    this.postBlind(this.players[this.bigBlindIndex], this.config.bigBlind, 'BB');
    this.currentBet = this.config.bigBlind;
    this.minRaise = this.config.bigBlind;

    this.currentIndex = this.findNextToAct(this.nextActiveIndex(this.bigBlindIndex));
    if (this.currentIndex === -1) this.endBettingRound();
  }

  private postBlind(p: Player, amount: number, label: string): void {
    const paid = this.commit(p, amount);
    p.lastAction = `${label} $${paid}`;
    this.addLog(`${p.name} posts ${label} $${paid}`, 'blind', p.id);
  }

  private commit(p: Player, amount: number): number {
    const paid = Math.min(amount, p.chips);
    p.chips -= paid;
    p.bet += paid;
    p.totalCommitted += paid;
    if (p.chips === 0) p.allIn = true;
    return paid;
  }

  getLegalActions(playerId: string): LegalActions | null {
    const p = this.currentPlayer;
    if (!p || p.id !== playerId || !this.isHandInProgress) return null;

    const toCall = Math.max(0, this.currentBet - p.bet);
    const maxRaiseTo = p.bet + p.chips;
    const baseMin = this.currentBet === 0 ? this.config.bigBlind : this.currentBet + this.minRaise;

    return {
      canFold: true,
      canCheck: toCall === 0,
      canCall: toCall > 0,
      callAmount: Math.min(toCall, p.chips),
      canBet: this.currentBet === 0 && p.chips > 0,
      // If the player already acted and wasn't re-opened by a full raise, they may only call/fold.
      canRaise: this.currentBet > 0 && maxRaiseTo > this.currentBet && !p.hasActed,
      minRaiseTo: Math.min(baseMin, maxRaiseTo),
      maxRaiseTo,
    };
  }

  act(playerId: string, action: PlayerAction): void {
    const p = this.currentPlayer;
    const legal = this.getLegalActions(playerId);
    if (!p || !legal) throw new Error('Not your turn');

    switch (action.type) {
      case 'fold':
        p.folded = true;
        p.lastAction = 'Fold';
        this.addLog(`${p.name} folds`, 'fold', p.id);
        break;

      case 'check':
        if (!legal.canCheck) throw new Error('Cannot check');
        p.lastAction = 'Check';
        this.addLog(`${p.name} checks`, 'check', p.id);
        break;

      case 'call': {
        if (!legal.canCall) throw new Error('Nothing to call');
        const paid = this.commit(p, legal.callAmount);
        p.lastAction = p.allIn ? `All-in $${p.bet}` : `Call $${paid}`;
        this.addLog(`${p.name} ${p.allIn ? 'calls all-in' : 'calls'} $${paid}`, p.allIn ? 'allin' : 'call', p.id);
        break;
      }

      case 'bet':
      case 'raise':
      case 'allin': {
        const target = action.type === 'allin'
          ? legal.maxRaiseTo
          : Math.min(Math.floor(action.amount ?? 0), legal.maxRaiseTo);

        if (target <= this.currentBet) {
          // An "all-in" that doesn't exceed the current bet is just a call.
          if (action.type !== 'allin') throw new Error('Raise too small');
          if (legal.canCall) return this.act(playerId, { type: 'call' });
          return this.act(playerId, { type: 'check' });
        }
        const isAllIn = target === legal.maxRaiseTo;
        if (!isAllIn && target < legal.minRaiseTo) throw new Error(`Minimum is ${legal.minRaiseTo}`);
        if (this.currentBet > 0 && !legal.canRaise && !isAllIn) throw new Error('Cannot raise');

        const raiseSize = target - this.currentBet;
        const wasBet = this.currentBet === 0;
        this.commit(p, target - p.bet);

        if (raiseSize >= this.minRaise) {
          // Full raise: re-opens the action for everyone else.
          this.minRaise = raiseSize;
          for (const o of this.players) if (o !== p) o.hasActed = false;
        }
        this.currentBet = target;
        this.aggression = wasBet ? 1 : this.aggression + 1;
        const kind: EventKind = p.allIn ? 'allin' : wasBet ? 'bet' : this.aggression >= 3 ? 'reraise' : 'raise';
        const verb = { allin: 'All-in', bet: 'Bet', raise: 'Raise', reraise: 'Re-raise' }[kind as 'allin'];
        p.lastAction = `${verb} $${target}`;
        const text = { allin: 'goes all-in', bet: 'bets', raise: 'raises to', reraise: 're-raises to' }[kind as 'allin'];
        this.addLog(`${p.name} ${text} $${target}`, kind, p.id);
        break;
      }
    }

    p.hasActed = true;
    this.advance();
  }

  private advance(): void {
    const live = this.players.filter(p => !p.folded);
    if (live.length === 1) {
      this.awardUncontested(live[0]);
      return;
    }
    const next = this.findNextToAct(this.nextIndex(this.currentIndex));
    if (next === -1) this.endBettingRound();
    else this.currentIndex = next;
  }

  /** First seat (starting at `from`, inclusive) that still needs to act. */
  private findNextToAct(from: number): number {
    const n = this.players.length;
    for (let k = 0; k < n; k++) {
      const i = (from + k) % n;
      const p = this.players[i];
      if (p.folded || p.allIn) continue;
      if (!p.hasActed || p.bet < this.currentBet) return i;
    }
    return -1;
  }

  private endBettingRound(): void {
    for (const p of this.players) {
      p.bet = 0;
      p.hasActed = false;
    }
    this.currentBet = 0;
    this.aggression = 0;
    this.minRaise = this.config.bigBlind;
    this.currentIndex = -1;

    const canAct = this.players.filter(p => !p.folded && !p.allIn);
    const runOut = canAct.length <= 1;

    switch (this.street) {
      case 'preflop': this.dealBoard(3, 'flop'); break;
      case 'flop': this.dealBoard(1, 'turn'); break;
      case 'turn': this.dealBoard(1, 'river'); break;
      case 'river': this.showdown(); return;
    }

    if (runOut) {
      this.endBettingRound(); // keep dealing until showdown
      return;
    }
    for (const p of this.players) if (!p.folded && !p.allIn) p.lastAction = undefined;
    this.currentIndex = this.findNextToAct(this.nextIndex(this.dealerIndex));
  }

  private dealBoard(count: number, street: Street): void {
    this.deck.deal(); // burn
    for (let i = 0; i < count; i++) this.board.push(this.deck.deal());
    this.street = street;
    this.addLog(`${street.toUpperCase()}: ${this.board.map(cardToString).join(' ')}`, street as EventKind);
  }

  private awardUncontested(winner: Player): void {
    const amount = this.totalPot;
    winner.chips += amount;
    this.winners = [{ playerId: winner.id, amount, handName: '', bestCards: [] }];
    this.pots = [{ amount, eligible: [winner.id] }];
    this.addLog(`${winner.name} wins $${amount}`, 'win', winner.id);
    // Everyone else folded: show the rest of the board anyway (for interest only).
    if (this.board.length < 5) {
      this.runOutFrom = this.board.length;
      while (this.board.length < 5) {
        this.deck.deal(); // burn, like a real dealer: before the flop, the turn and the river
        const count = this.board.length === 0 ? 3 : 1;
        for (let i = 0; i < count; i++) this.board.push(this.deck.deal());
      }
      this.addLog(`Rest of the board: ${this.board.slice(this.runOutFrom).map(cardToString).join(' ')}`, 'info');
    }
    this.finishHand();
  }

  private showdown(): void {
    this.street = 'showdown';
    this.pots = this.buildPots();
    const live = this.players.filter(p => !p.folded);
    const results = new Map(live.map(p => [p.id, evaluateHand([...p.holeCards, ...this.board])]));
    const totals = new Map<string, Winner>();

    for (const pot of this.pots) {
      const best = Math.max(...pot.eligible.map(id => results.get(id)!.score));
      // Order winners clockwise from the dealer so odd chips go to the first one.
      const potWinners = this.seatOrderFromDealer().filter(
        p => pot.eligible.includes(p.id) && results.get(p.id)!.score === best,
      );
      const share = Math.floor(pot.amount / potWinners.length);
      let remainder = pot.amount - share * potWinners.length;

      for (const w of potWinners) {
        const won = share + (remainder-- > 0 ? 1 : 0);
        w.chips += won;
        const r = results.get(w.id)!;
        const prev = totals.get(w.id);
        totals.set(w.id, {
          playerId: w.id, amount: (prev?.amount ?? 0) + won, handName: r.name, bestCards: r.cards,
        });
      }
    }

    for (const p of live) {
      const r = results.get(p.id)!;
      this.addLog(`${p.name} shows ${p.holeCards.map(cardToString).join(' ')} (${r.name})`, 'show', p.id);
    }
    this.winners = [...totals.values()];
    for (const w of this.winners) {
      this.addLog(`${this.find(w.playerId)!.name} wins $${w.amount} with ${w.handName}`, 'win', w.playerId);
    }
    this.finishHand();
  }

  /** Split the money into a main pot and side pots based on how much each player committed. */
  buildPots(): Pot[] {
    const live = this.players.filter(p => !p.folded);
    const levels = [...new Set(live.map(p => p.totalCommitted))].sort((a, b) => a - b);
    const pots: Pot[] = [];
    let prev = 0;
    for (const level of levels) {
      const amount = this.players.reduce(
        (s, p) => s + Math.min(p.totalCommitted, level) - Math.min(p.totalCommitted, prev), 0,
      );
      const eligible = live.filter(p => p.totalCommitted >= level).map(p => p.id);
      if (amount > 0) {
        // Merge with previous pot if the same players are eligible.
        const last = pots[pots.length - 1];
        if (last && last.eligible.join() === eligible.join()) last.amount += amount;
        else pots.push({ amount, eligible });
      }
      prev = level;
    }
    // Folded players may have committed more than any live player (e.g. two players
    // put in a big raise and later both folded). That dead money goes to the top pot.
    const dead = this.totalPot - pots.reduce((s, p) => s + p.amount, 0);
    if (dead > 0 && pots.length) pots[pots.length - 1].amount += dead;
    return pots;
  }

  private finishHand(): void {
    this.street = 'showdown';
    this.currentIndex = -1;
    for (const p of this.players) p.bet = 0;
    // People who left during the hand are gone now (not left sitting there greyed out).
    if (this.leaving.size) {
      this.mutateSeating(() => (this.players = this.players.filter(p => !this.leaving.has(p.id))));
      this.leaving.clear();
    }
  }

  /** Seats taken (not counting people who left during the current hand). */
  get seatedCount(): number {
    return this.players.filter(p => !this.leaving.has(p.id)).length;
  }

  // -------------------------------------------------------------- helpers

  private nextIndex(i: number): number {
    return (i + 1) % this.players.length;
  }

  /** Next seat that is dealt into the hand (not sitting out / busted). */
  private nextActiveIndex(i: number): number {
    const n = this.players.length;
    for (let k = 1; k <= n; k++) {
      const j = (((i + k) % n) + n) % n;
      const p = this.players[j];
      if (!p.sittingOut && (this.isHandInProgress ? !p.folded : p.chips > 0)) return j;
    }
    return -1;
  }

  private seatOrderFromDealer(): Player[] {
    const n = this.players.length;
    return Array.from({ length: n }, (_, k) => this.players[(this.dealerIndex + 1 + k) % n]);
  }

  addLog(text: string, kind: EventKind = 'info', playerId?: string): void {
    this.log.push({ id: ++this.logId, text, kind, playerId, at: Date.now() });
    if (this.log.length > 200) this.log.shift();
  }
}
