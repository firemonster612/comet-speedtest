------------------------------ MODULE WorkerPool ------------------------------
(***************************************************************************)
(* The workers of one measurement phase: creation and the inline fallback. *)
(*                                                                         *)
(*   packages/core/src/workers/createWorker.ts  createWorker,              *)
(*       createInlineWorker, preferInline (module state, sticky)           *)
(*   packages/core/src/workers/workerPool.ts    WorkerPool.start, attach,  *)
(*       retry, stop, reportError                                          *)
(*   packages/core/src/engine/phases.ts         runWorkerPhase: creates    *)
(*       and starts slots in order, stops the pool once in `finally`       *)
(*                                                                         *)
(* A slot is one pool.start(id, ...) call. Each slot has a primary worker  *)
(* (from createWorker) and at most one fallback worker (from the fallback  *)
(* createWorker returned, which WorkerPool.retry calls when the primary    *)
(* fails before its first message). JavaScript runs one task at a time, so *)
(* each action is one synchronous slice: a call from runWorkerPhase, a     *)
(* worker event, the fallback promise settling, or a stop() timer firing.  *)
(*                                                                         *)
(* Each action records what it makes observable in `out`: calls into the  *)
(* pool, worker events and fallback settlements (the environment's         *)
(* inputs), and what the pool does in response (posting, terminating,      *)
(* delivering and reporting). Trace validation (PoolTrace.tla) matches     *)
(* recorded runs of the real code against it.                              *)
(*                                                                         *)
(* Assumptions, from runWorkerPhase: slots are created and started in      *)
(* order, a created slot is started before anything else is created or     *)
(* the pool stops, and stop() is called once, after every start. A worker  *)
(* posts and fails only after start() attached it (its events are          *)
(* macrotasks; creation and start share one microtask sequence). Each      *)
(* worker fails at most once. `/.vite/deps/` acts as preferInline set from *)
(* the start (PreferChoices).                                              *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS
  \* @type: Int;
  Slots,          \* pool.start calls in the phase
  \* @type: Set(Bool);
  InlineChoices,  \* inline Blob workers available (built sources and Blob URLs)
  \* @type: Set(Bool);
  PreferChoices   \* preferInline when the phase starts (an earlier fallback)

SlotIds == 1..Slots
Roles == {"P", "F"}
Workers == SlotIds \X Roles

(* @typeAlias: obs = { k: Str, i: Int, w: Str, x: Str, ps: Set({ i: Int, w: Str }) }; *)
WorkerPool_aliases == TRUE

\* @type: (Str, Int, Str, Str) => $obs;
Obs(k, i, w, x) == [k |-> k, i |-> i, w |-> w, x |-> x, ps |-> {}]

VARIABLES
  \* @type: Bool;
  preferInline,  \* createWorker.ts preferInline
  \* @type: Bool;
  inlineOk,      \* createInlineWorker returns a worker (fixed per environment)
  \* @type: Bool;
  stopped,       \* stop() has run (this.workers emptied)
  \* @type: Int -> Str;
  slot,          \* "none" | "created" (createWorker returned) | "started"
  \* @type: Int -> Bool;
  hasFb,         \* the WorkerHandle carried a fallback
  \* @type: Int -> Bool;
  stickyAt,      \* preferInline when the slot was created
  \* @type: Int -> Bool;
  curF,          \* managed.worker is the fallback worker
  \* @type: Int -> Str;
  fb,            \* fallback promise: "none" | "pending" | "done"
  \* @type: Int -> Int;
  reports,       \* error events reportError delivered for the slot
  \* @type: <<Int, Str>> -> Str;
  life,          \* "none" | "live" | "dead" (terminate() called)
  \* @type: <<Int, Str>> -> Bool;
  att,           \* onmessage/onerror attached by the pool
  \* @type: <<Int, Str>> -> Bool;
  cmd,           \* got the start command
  \* @type: <<Int, Str>> -> Bool;
  got,           \* the pool received a message from it (receivedMessage)
  \* @type: <<Int, Str>> -> Str;
  handled,       \* its error: "" | "retried" | "reported" | "dropped"
  \* @type: <<Int, Str>> -> Bool;
  tp,            \* a stop() setTimeout(terminate) is pending for it
  \* @type: Seq($obs);
  out            \* what this step made observable

vars == <<preferInline, inlineOk, stopped, slot, hasFb, stickyAt, curF, fb,
          reports, life, att, cmd, got, handled, tp, out>>

\* @type: Int => <<Int, Str>>;
P(i) == <<i, "P">>
\* @type: Int => <<Int, Str>>;
F(i) == <<i, "F">>
\* @type: Int => <<Int, Str>>;
Cur(i) == IF curF[i] THEN F(i) ELSE P(i)
InPool(i) == slot[i] = "started" /\ ~stopped
Started == {i \in SlotIds : slot[i] = "started"}

Init ==
  /\ preferInline \in PreferChoices
  /\ inlineOk \in InlineChoices
  /\ stopped = FALSE
  /\ slot = [i \in SlotIds |-> "none"]
  /\ hasFb = [i \in SlotIds |-> FALSE]
  /\ stickyAt = [i \in SlotIds |-> FALSE]
  /\ curF = [i \in SlotIds |-> FALSE]
  /\ fb = [i \in SlotIds |-> "none"]
  /\ reports = [i \in SlotIds |-> 0]
  /\ life = [w \in Workers |-> "none"]
  /\ att = [w \in Workers |-> FALSE]
  /\ cmd = [w \in Workers |-> FALSE]
  /\ got = [w \in Workers |-> FALSE]
  /\ handled = [w \in Workers |-> ""]
  /\ tp = [w \in Workers |-> FALSE]
  /\ out = <<>>

(* createWorker(kind, name): the inline worker when preferInline is set and
   inline workers exist (no fallback); otherwise the URL worker, with a
   fallback to the inline one. *)
Create(i) ==
  LET inline == preferInline /\ inlineOk IN
  /\ ~stopped
  /\ slot[i] = "none"
  /\ \A j \in SlotIds : j < i => slot[j] = "started"
  /\ slot' = [slot EXCEPT ![i] = "created"]
  /\ hasFb' = [hasFb EXCEPT ![i] = ~inline]
  /\ stickyAt' = [stickyAt EXCEPT ![i] = preferInline]
  /\ life' = [life EXCEPT ![P(i)] = "live"]
  /\ out' = <<Obs("create", i, "", ""),
              Obs("new", i, "P", IF inline THEN "blob" ELSE "url"),
              Obs("handle", i, "", IF inline THEN "no-fallback" ELSE "fallback")>>
  /\ UNCHANGED <<preferInline, inlineOk, stopped, curF, fb, reports, att, cmd,
                 got, handled, tp>>

\* pool.start: attach handlers and post the start command.
Start(i) ==
  /\ slot[i] = "created"
  /\ slot' = [slot EXCEPT ![i] = "started"]
  /\ att' = [att EXCEPT ![P(i)] = TRUE]
  /\ cmd' = [cmd EXCEPT ![P(i)] = TRUE]
  /\ out' = <<Obs("start", i, "", ""), Obs("post", i, "P", "start")>>
  /\ UNCHANGED <<preferInline, inlineOk, stopped, hasFb, stickyAt, curF, fb,
                 reports, life, got, handled, tp>>

(* A worker posts a message. The pool's onmessage forwards it to onEvent;
   once stop() (or retry) cleared the handler, it is dropped. *)
\* @type: <<Int, Str>> => Bool;
Msg(w) ==
  /\ life[w] = "live" /\ cmd[w]
  /\ IF att[w]
     THEN /\ got' = [got EXCEPT ![w] = TRUE]
          /\ out' = <<Obs("msg", w[1], w[2], ""), Obs("deliver", w[1], "", "")>>
     ELSE /\ out' = <<Obs("msg", w[1], w[2], "")>>
          /\ UNCHANGED got
  /\ UNCHANGED <<preferInline, inlineOk, stopped, slot, hasFb, stickyAt, curF, fb,
                 reports, life, att, cmd, handled, tp>>

(* A worker's error event. Before its first message, a worker started with
   a fallback is swapped: retry detaches and terminates it and calls the
   fallback, which sets preferInline. Otherwise reportError. *)
\* @type: <<Int, Str>> => Bool;
Err(w) ==
  LET i == w[1] IN
  /\ life[w] = "live" /\ cmd[w] /\ handled[w] = ""
  /\ IF ~att[w]
     THEN /\ handled' = [handled EXCEPT ![w] = "dropped"]
          /\ out' = <<Obs("error", i, w[2], "")>>
          /\ UNCHANGED <<preferInline, fb, reports, life, att>>
     ELSE IF w[2] = "P" /\ hasFb[i] /\ ~got[w]
     THEN /\ handled' = [handled EXCEPT ![w] = "retried"]
          /\ att' = [att EXCEPT ![w] = FALSE]
          /\ life' = [life EXCEPT ![w] = "dead"]
          /\ fb' = [fb EXCEPT ![i] = "pending"]
          /\ preferInline' = TRUE
          /\ out' = <<Obs("error", i, w[2], ""), Obs("terminate", i, w[2], ""),
                      Obs("fallback-called", i, "", "")>>
          /\ UNCHANGED reports
     ELSE /\ handled' = [handled EXCEPT ![w] = "reported"]
          /\ reports' = [reports EXCEPT ![i] = @ + 1]
          /\ out' = <<Obs("error", i, w[2], ""), Obs("report", i, "", "")>>
          /\ UNCHANGED <<preferInline, fb, life, att>>
  /\ UNCHANGED <<inlineOk, stopped, slot, hasFb, stickyAt, curF, cmd, got, tp>>

(* The fallback promise settles: createInlineWorker made the inline worker,
   or null. retry then terminates it if the pool has stopped, reports the
   original error if there is none, or attaches it with the start command. *)
FallbackSettles(i) ==
  LET made == IF inlineOk THEN <<Obs("new", i, "F", "blob")>> ELSE <<>>
      settled == Obs("fallback-settled", i, "", IF inlineOk THEN "worker" ELSE "null")
  IN
  /\ fb[i] = "pending"
  /\ fb' = [fb EXCEPT ![i] = "done"]
  /\ IF ~InPool(i)
     THEN /\ life' = [life EXCEPT ![F(i)] = IF inlineOk THEN "dead" ELSE "none"]
          /\ out' = made \o <<settled>>
                     \o (IF inlineOk THEN <<Obs("terminate", i, "F", "")>> ELSE <<>>)
          /\ UNCHANGED <<curF, reports, att, cmd>>
     ELSE IF ~inlineOk
     THEN /\ reports' = [reports EXCEPT ![i] = @ + 1]
          /\ out' = <<settled, Obs("report", i, "", "")>>
          /\ UNCHANGED <<curF, life, att, cmd>>
     ELSE /\ curF' = [curF EXCEPT ![i] = TRUE]
          /\ life' = [life EXCEPT ![F(i)] = "live"]
          /\ att' = [att EXCEPT ![F(i)] = TRUE]
          /\ cmd' = [cmd EXCEPT ![F(i)] = TRUE]
          /\ out' = made \o <<settled, Obs("post", i, "F", "start")>>
          /\ UNCHANGED reports
  /\ UNCHANGED <<preferInline, inlineOk, stopped, slot, hasFb, stickyAt, got,
                 handled, tp>>

(* stop(): for each managed worker, detach the handlers (queued messages are
   dropped), post "stop" and schedule terminate(); then empty the pool. The
   posts are one observation, the set of workers posted to. *)
Stop ==
  LET posted == {Cur(i) : i \in Started} IN
  /\ ~stopped
  /\ \A i \in SlotIds : slot[i] # "created"
  /\ stopped' = TRUE
  /\ att' = [w \in Workers |-> IF w \in posted THEN FALSE ELSE att[w]]
  /\ tp' = [w \in Workers |-> tp[w] \/ w \in posted]
  /\ out' = <<[Obs("stop", 0, "", "") EXCEPT !.ps = {[i |-> w[1], w |-> w[2]] : w \in posted}]>>
  /\ UNCHANGED <<preferInline, inlineOk, slot, hasFb, stickyAt, curF, fb, reports,
                 life, cmd, got, handled>>

\* A stop() timer fires: terminate() (again, if retry already terminated it).
\* @type: <<Int, Str>> => Bool;
TimerTerminate(w) ==
  /\ tp[w]
  /\ tp' = [tp EXCEPT ![w] = FALSE]
  /\ life' = [life EXCEPT ![w] = IF @ = "none" THEN "none" ELSE "dead"]
  /\ out' = <<Obs("terminate", w[1], w[2], "")>>
  /\ UNCHANGED <<preferInline, inlineOk, stopped, slot, hasFb, stickyAt, curF, fb,
                 reports, att, cmd, got, handled>>

Next ==
  \/ Stop
  \/ \E i \in SlotIds : Create(i) \/ Start(i) \/ FallbackSettles(i)
  \/ \E w \in Workers : Msg(w) \/ Err(w) \/ TimerTerminate(w)

(* The fallback promise settles and stop()'s timers fire eventually. Worker
   events and the pool's caller are not assumed to happen. *)
Fairness ==
  /\ \A i \in SlotIds : WF_vars(FallbackSettles(i))
  /\ \A w \in Workers : WF_vars(TimerTerminate(w))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties. *)

TypeOK ==
  /\ preferInline \in BOOLEAN /\ inlineOk \in BOOLEAN /\ stopped \in BOOLEAN
  /\ slot \in [SlotIds -> {"none", "created", "started"}]
  /\ hasFb \in [SlotIds -> BOOLEAN]
  /\ stickyAt \in [SlotIds -> BOOLEAN]
  /\ curF \in [SlotIds -> BOOLEAN]
  /\ fb \in [SlotIds -> {"none", "pending", "done"}]
  /\ reports \in [SlotIds -> 0..2]
  /\ life \in [Workers -> {"none", "live", "dead"}]
  /\ att \in [Workers -> BOOLEAN]
  /\ cmd \in [Workers -> BOOLEAN]
  /\ got \in [Workers -> BOOLEAN]
  /\ handled \in [Workers -> {"", "retried", "reported", "dropped"}]
  /\ tp \in [Workers -> BOOLEAN]

\* After stop(), nothing reaches onEvent: no message, no error report.
NoEventAfterStop ==
  \A n \in DOMAIN out : out[n].k \in {"deliver", "report"} => ~stopped

\* After stop(), no worker is given the start command.
NoCommandAfterStop ==
  \A n \in DOMAIN out : out[n].k = "post" /\ out[n].x = "start" => ~stopped

(* After stop(), the pool keeps no worker: none has handlers attached, and
   every live one has a terminate() scheduled. *)
StoppedPoolKeepsNoWorker ==
  stopped => \A w \in Workers : ~att[w] /\ (life[w] = "live" => tp[w])

\* A slot never has two live workers: the failed primary dies before its replacement.
OneWorkerPerSlot == \A i \in SlotIds : ~(life[P(i)] = "live" /\ life[F(i)] = "live")

(* A worker is replaced only when it fails before its first message and was
   started with a fallback, at most once per slot; every other failure of a
   running worker is reported, and one is dropped only after stop(). *)
FailureHandled ==
  \A w \in Workers :
    /\ handled[w] = "retried" => w[2] = "P" /\ ~got[w] /\ hasFb[w[1]]
    /\ handled[w] = "dropped" => stopped
    /\ fb[w[1]] # "none" => handled[P(w[1])] = "retried"

(* Once a fallback was needed, preferInline stays set, and every later
   createWorker uses the inline worker directly when one exists. *)
PreferInlineSticky ==
  /\ (\E i \in SlotIds : fb[i] # "none") => preferInline
  /\ \A i \in SlotIds : slot[i] # "none" /\ stickyAt[i] /\ inlineOk => ~hasFb[i]

Safety ==
  /\ NoEventAfterStop /\ NoCommandAfterStop /\ StoppedPoolKeepsNoWorker
  /\ OneWorkerPerSlot /\ FailureHandled /\ PreferInlineSticky

\* Liveness: a stopped pool leaves no live worker.
StoppedPoolLeavesNoLiveWorker ==
  stopped ~> \A w \in Workers : life[w] # "live"

\* Liveness: a replaced worker's slot ends with its fallback, a report, or a stop.
ReplacementResolves ==
  \A i \in SlotIds :
    (fb[i] = "pending") ~> (att[F(i)] \/ reports[i] > 0 \/ stopped)

-----------------------------------------------------------------------------
(* Inductive invariant, checked by Apalache: Init => IndInv and
   IndInv /\ Next => IndInv' (IndInv includes Safety). SlotShape and
   WorkerShape say what each slot and worker record looks like at each point.
   No action reads `out`, so the step check starts from IndInvStart
   (out = <<>>): a state's successors don't depend on its `out`. *)

\* Bounds for the Apalache checks.
ConstInit ==
  /\ Slots = 3
  /\ InlineChoices = BOOLEAN /\ PreferChoices = BOOLEAN

SlotShape(i) ==
  /\ \A j \in SlotIds : j < i /\ slot[i] # "none" => slot[j] = "started"
  /\ slot[i] = "none" =>
       /\ life[P(i)] = "none" /\ handled[P(i)] = "" /\ ~got[P(i)] /\ ~tp[P(i)]
  /\ slot[i] # "started" =>
       /\ fb[i] = "none" /\ ~curF[i] /\ reports[i] = 0
       /\ ~att[P(i)] /\ ~cmd[P(i)]
       /\ life[F(i)] = "none" /\ ~att[F(i)] /\ ~cmd[F(i)] /\ handled[F(i)] = ""
       /\ ~got[F(i)] /\ ~tp[F(i)]
  /\ slot[i] = "created" => life[P(i)] = "live" /\ ~stopped
  /\ slot[i] = "started" => cmd[P(i)]
  /\ slot[i] # "none" => hasFb[i] = ~(stickyAt[i] /\ inlineOk)
  /\ (fb[i] = "none") = (handled[P(i)] # "retried")
  /\ fb[i] # "none" => life[P(i)] = "dead" /\ ~att[P(i)] /\ preferInline /\ hasFb[i]
  /\ fb[i] # "done" => life[F(i)] = "none" /\ ~curF[i]
  /\ curF[i] = cmd[F(i)]
  /\ life[F(i)] = "live" => curF[i]
  /\ curF[i] => inlineOk
  /\ reports[i] <= 1
  /\ fb[i] = "pending" \/ handled[P(i)] = "" => reports[i] = 0
  /\ curF[i] /\ handled[F(i)] # "reported" => reports[i] = 0

\* @type: <<Int, Str>> => Bool;
WorkerShape(w) ==
  /\ att[w] => life[w] = "live" /\ cmd[w] /\ ~stopped /\ w = Cur(w[1])
  /\ life[w] = "live" /\ cmd[w] /\ ~stopped => att[w]
  /\ got[w] \/ handled[w] # "" => cmd[w]
  /\ tp[w] => stopped /\ w = Cur(w[1]) /\ slot[w[1]] = "started"
  /\ cmd[w] => life[w] # "none"
  /\ w[2] = "F" /\ life[w] # "none" => life[P(w[1])] = "dead"

StateInv ==
  /\ TypeOK
  /\ inlineOk \in InlineChoices
  /\ stopped => \A i \in SlotIds : slot[i] # "created"
  /\ \A i \in SlotIds : SlotShape(i)
  /\ \A w \in Workers : WorkerShape(w)

IndInv == StateInv /\ Safety

IndInvStart == StateInv /\ out = <<>> /\ Safety

-----------------------------------------------------------------------------
(* Reachability witnesses: each must be VIOLATED (the situation occurs). *)

W_StopDuringPendingFallback == ~\E i \in SlotIds : stopped /\ fb[i] = "pending"
W_FallbackAfterStopTerminated ==
  ~\E i \in SlotIds : life[F(i)] = "dead" /\ ~cmd[F(i)]
W_QueuedMessageDropped == ~(Len(out) = 1 /\ out[1].k = "msg")
W_ErrorAfterMessageReported ==
  ~\E w \in Workers : handled[w] = "reported" /\ got[w]
W_FallbackRuns == ~\E i \in SlotIds : att[F(i)] /\ got[F(i)]
W_NoInlineReported == ~\E i \in SlotIds : fb[i] = "done" /\ ~inlineOk /\ reports[i] > 0
W_StickyInlineSlot ==
  ~\E i \in SlotIds : stickyAt[i] /\ inlineOk /\ slot[i] = "started" /\ ~hasFb[i]
=============================================================================
