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
(* each action is one synchronous slice: a step of createWorker (it awaits *)
(* the inline worker's Blob URL), a pool call from runWorkerPhase, a       *)
(* worker event, the fallback promise settling, or a stop() timer firing.  *)
(*                                                                         *)
(* The environment decides what the inline path does (`inline`): "ok"     *)
(* makes an inline worker, "none" yields null (no built sources, no Blob   *)
(* URLs), "throws" rejects (the sources chunk fails to load, or CSP        *)
(* forbids blob: workers). It holds for the whole phase: createInlineWorker *)
(* caches the Blob URL, and CSP doesn't change.                            *)
(*                                                                         *)
(* Each action records what it makes observable in `out`: calls into the  *)
(* pool and createWorker, worker events and fallback settlements (the      *)
(* environment's inputs), and what the code does in response (creating,    *)
(* posting, terminating, delivering, reporting). Trace validation          *)
(* (PoolTrace.tla) matches recorded runs of the real code against it.      *)
(*                                                                         *)
(* Assumptions, from runWorkerPhase: slots are created and started in      *)
(* order, a created slot is started before anything else is created or     *)
(* the pool stops, and stop() is called once, after every start or after   *)
(* createWorker rejects. A worker posts and fails only after start()       *)
(* attached it (its events are macrotasks) and only while not terminated;  *)
(* it fails at most once. `/.vite/deps/` acts as preferInline set from the *)
(* start (PreferChoices).                                                  *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS
  \* @type: Int;
  Slots,          \* pool.start calls in the phase
  \* @type: Set(Str);
  InlineChoices,  \* what the inline path does: "ok" | "none" | "throws"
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
  \* @type: Str;
  inline,        \* what createInlineWorker does (fixed per environment)
  \* @type: Bool;
  stopped,       \* stop() has run (this.workers emptied)
  \* @type: Int -> Str;
  slot,          \* "none" | "calling" | "made" | "created" | "started" | "failed"
  \* @type: Int -> Bool;
  hasFb,         \* the WorkerHandle carried a fallback
  \* @type: Int -> Bool;
  stickyAt,      \* preferInline when createWorker was called for the slot
  \* @type: Int -> Bool;
  curF,          \* managed.worker is the fallback worker
  \* @type: Int -> Str;
  fb,            \* "none" | "pending" | "attached" | "reported" | "discarded"
  \* @type: <<Int, Str>> -> Int;
  reported,      \* reportError calls for this worker's failure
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

vars == <<preferInline, inline, stopped, slot, hasFb, stickyAt, curF, fb,
          reported, life, att, cmd, got, handled, tp, out>>

\* @type: Int => <<Int, Str>>;
P(i) == <<i, "P">>
\* @type: Int => <<Int, Str>>;
F(i) == <<i, "F">>
\* @type: Int => <<Int, Str>>;
Cur(i) == IF curF[i] THEN F(i) ELSE P(i)
InPool(i) == slot[i] = "started" /\ ~stopped
Started == {i \in SlotIds : slot[i] = "started"}
Creating == {"calling", "made", "created"}

Init ==
  /\ preferInline \in PreferChoices
  /\ inline \in InlineChoices
  /\ stopped = FALSE
  /\ slot = [i \in SlotIds |-> "none"]
  /\ hasFb = [i \in SlotIds |-> FALSE]
  /\ stickyAt = [i \in SlotIds |-> FALSE]
  /\ curF = [i \in SlotIds |-> FALSE]
  /\ fb = [i \in SlotIds |-> "none"]
  /\ reported = [w \in Workers |-> 0]
  /\ life = [w \in Workers |-> "none"]
  /\ att = [w \in Workers |-> FALSE]
  /\ cmd = [w \in Workers |-> FALSE]
  /\ got = [w \in Workers |-> FALSE]
  /\ handled = [w \in Workers |-> ""]
  /\ tp = [w \in Workers |-> FALSE]
  /\ out = <<>>

\* createWorker(kind, name) is called: it reads preferInline.
CreateCall(i) ==
  /\ ~stopped
  /\ slot[i] = "none"
  /\ \A j \in SlotIds : j < i => slot[j] = "started"
  /\ slot' = [slot EXCEPT ![i] = "calling"]
  /\ stickyAt' = [stickyAt EXCEPT ![i] = preferInline]
  /\ out' = <<Obs("create", i, "", "")>>
  /\ UNCHANGED <<preferInline, inline, stopped, hasFb, curF, fb, reported, life,
                 att, cmd, got, handled, tp>>

(* createWorker makes the worker: with preferInline, the inline worker (no
   fallback) when there is one, and it rejects when the inline path throws;
   otherwise the URL worker, with a fallback to the inline one. *)
CreateMake(i) ==
  LET inl == stickyAt[i] /\ inline = "ok" IN
  /\ slot[i] = "calling"
  /\ IF stickyAt[i] /\ inline = "throws"
     THEN /\ slot' = [slot EXCEPT ![i] = "failed"]
          /\ out' = <<Obs("create-threw", i, "", "")>>
          /\ UNCHANGED <<hasFb, life>>
     ELSE /\ slot' = [slot EXCEPT ![i] = "made"]
          /\ hasFb' = [hasFb EXCEPT ![i] = ~inl]
          /\ life' = [life EXCEPT ![P(i)] = "live"]
          /\ out' = <<Obs("new", i, "P", IF inl THEN "blob" ELSE "url")>>
  /\ UNCHANGED <<preferInline, inline, stopped, stickyAt, curF, fb, reported, att,
                 cmd, got, handled, tp>>

\* createWorker's promise resolves with the WorkerHandle.
CreateReturn(i) ==
  /\ slot[i] = "made"
  /\ slot' = [slot EXCEPT ![i] = "created"]
  /\ out' = <<Obs("handle", i, "", IF hasFb[i] THEN "fallback" ELSE "no-fallback")>>
  /\ UNCHANGED <<preferInline, inline, stopped, hasFb, stickyAt, curF, fb, reported,
                 life, att, cmd, got, handled, tp>>

\* pool.start: attach handlers and post the start command.
Start(i) ==
  /\ slot[i] = "created"
  /\ slot' = [slot EXCEPT ![i] = "started"]
  /\ att' = [att EXCEPT ![P(i)] = TRUE]
  /\ cmd' = [cmd EXCEPT ![P(i)] = TRUE]
  /\ out' = <<Obs("start", i, "", ""), Obs("post", i, "P", "start")>>
  /\ UNCHANGED <<preferInline, inline, stopped, hasFb, stickyAt, curF, fb,
                 reported, life, got, handled, tp>>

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
  /\ UNCHANGED <<preferInline, inline, stopped, slot, hasFb, stickyAt, curF, fb,
                 reported, life, att, cmd, handled, tp>>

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
          /\ UNCHANGED <<preferInline, fb, reported, life, att>>
     ELSE IF w[2] = "P" /\ hasFb[i] /\ ~got[w]
     THEN /\ handled' = [handled EXCEPT ![w] = "retried"]
          /\ att' = [att EXCEPT ![w] = FALSE]
          /\ life' = [life EXCEPT ![w] = "dead"]
          /\ fb' = [fb EXCEPT ![i] = "pending"]
          /\ preferInline' = TRUE
          /\ out' = <<Obs("error", i, w[2], ""), Obs("terminate", i, w[2], ""),
                      Obs("fallback-called", i, "", "")>>
          /\ UNCHANGED reported
     ELSE /\ handled' = [handled EXCEPT ![w] = "reported"]
          /\ reported' = [reported EXCEPT ![w] = @ + 1]
          /\ out' = <<Obs("error", i, w[2], ""), Obs("report", i, "", "")>>
          /\ UNCHANGED <<preferInline, fb, life, att>>
  /\ UNCHANGED <<inline, stopped, slot, hasFb, stickyAt, curF, cmd, got, tp>>

(* The fallback runs in three slices. createInlineWorker makes the inline
   worker (when there is one); the fallback promise settles with it, with
   null, or with an error (retry's .catch turns that into null); then retry
   resumes. Other work can run between them, such as another createWorker
   awaiting the same Blob URL. *)
FallbackMake(i) ==
  /\ fb[i] = "pending" /\ inline = "ok"
  /\ fb' = [fb EXCEPT ![i] = "made"]
  /\ life' = [life EXCEPT ![F(i)] = "live"]
  /\ out' = <<Obs("new", i, "F", "blob")>>
  /\ UNCHANGED <<preferInline, inline, stopped, slot, hasFb, stickyAt, curF,
                 reported, att, cmd, got, handled, tp>>

FallbackSettle(i) ==
  /\ IF inline = "ok" THEN fb[i] = "made" ELSE fb[i] = "pending"
  /\ fb' = [fb EXCEPT ![i] = "settled"]
  /\ out' = <<Obs("fallback-settled", i, "",
                  CASE inline = "ok" -> "worker" [] inline = "none" -> "null"
                    [] OTHER -> "threw")>>
  /\ UNCHANGED <<preferInline, inline, stopped, slot, hasFb, stickyAt, curF,
                 reported, life, att, cmd, got, handled, tp>>

(* retry resumes: it terminates the fallback worker if the pool has stopped,
   reports the primary's failure if there is no worker, or attaches the
   worker with the start command. *)
RetryResume(i) ==
  LET ok == inline = "ok" IN
  /\ fb[i] = "settled"
  /\ IF ~InPool(i)
     THEN /\ fb' = [fb EXCEPT ![i] = "discarded"]
          /\ life' = [life EXCEPT ![F(i)] = IF ok THEN "dead" ELSE "none"]
          /\ out' = IF ok THEN <<Obs("terminate", i, "F", "")>> ELSE <<>>
          /\ UNCHANGED <<curF, reported, att, cmd>>
     ELSE IF ~ok
     THEN /\ fb' = [fb EXCEPT ![i] = "reported"]
          /\ reported' = [reported EXCEPT ![P(i)] = @ + 1]
          /\ out' = <<Obs("report", i, "", "")>>
          /\ UNCHANGED <<curF, life, att, cmd>>
     ELSE /\ fb' = [fb EXCEPT ![i] = "attached"]
          /\ curF' = [curF EXCEPT ![i] = TRUE]
          /\ att' = [att EXCEPT ![F(i)] = TRUE]
          /\ cmd' = [cmd EXCEPT ![F(i)] = TRUE]
          /\ out' = <<Obs("post", i, "F", "start")>>
          /\ UNCHANGED <<reported, life>>
  /\ UNCHANGED <<preferInline, inline, stopped, slot, hasFb, stickyAt, got,
                 handled, tp>>

(* stop(): for each managed worker, detach the handlers (queued messages are
   dropped), post "stop" and schedule terminate(); then empty the pool. The
   posts are one observation, the set of workers posted to. *)
Stop ==
  LET posted == {Cur(i) : i \in Started} IN
  /\ ~stopped
  /\ \A i \in SlotIds : slot[i] \notin Creating
  /\ stopped' = TRUE
  /\ att' = [w \in Workers |-> IF w \in posted THEN FALSE ELSE att[w]]
  /\ tp' = [w \in Workers |-> tp[w] \/ w \in posted]
  /\ out' = <<[Obs("stop", 0, "", "") EXCEPT !.ps = {[i |-> w[1], w |-> w[2]] : w \in posted}]>>
  /\ UNCHANGED <<preferInline, inline, slot, hasFb, stickyAt, curF, fb, reported,
                 life, cmd, got, handled>>

\* A stop() timer fires: terminate() (again, if retry already terminated it).
\* @type: <<Int, Str>> => Bool;
TimerTerminate(w) ==
  /\ tp[w]
  /\ tp' = [tp EXCEPT ![w] = FALSE]
  /\ life' = [life EXCEPT ![w] = IF @ = "none" THEN "none" ELSE "dead"]
  /\ out' = <<Obs("terminate", w[1], w[2], "")>>
  /\ UNCHANGED <<preferInline, inline, stopped, slot, hasFb, stickyAt, curF, fb,
                 reported, att, cmd, got, handled>>

(* The recorder waited until nothing was pending: no createWorker step,
   fallback or retry in flight, and no stop() timer left. Logging these
   quiet points pins down internal steps whose effect is otherwise invisible,
   such as retry resuming after the pool stopped. *)
Quiet ==
  /\ \A i \in SlotIds : slot[i] \notin {"calling", "made"}
  /\ \A i \in SlotIds : fb[i] \notin {"pending", "made", "settled"}
  /\ \A w \in Workers : ~tp[w]
  /\ out' = <<Obs("quiet", 0, "", "")>>
  /\ UNCHANGED <<preferInline, inline, stopped, slot, hasFb, stickyAt, curF, fb,
                 reported, life, att, cmd, got, handled, tp>>

Next ==
  \/ Stop
  \/ Quiet
  \/ \E i \in SlotIds :
       \/ CreateCall(i) \/ CreateMake(i) \/ CreateReturn(i) \/ Start(i)
       \/ FallbackMake(i) \/ FallbackSettle(i) \/ RetryResume(i)
  \/ \E w \in Workers : Msg(w) \/ Err(w) \/ TimerTerminate(w)

(* createWorker finishes, the fallback promise settles, and stop()'s timers
   fire eventually. Worker events and the pool's caller are not assumed. *)
Fairness ==
  /\ \A i \in SlotIds : WF_vars(CreateMake(i)) /\ WF_vars(CreateReturn(i))
  /\ \A i \in SlotIds : WF_vars(FallbackMake(i) \/ FallbackSettle(i) \/ RetryResume(i))
  /\ \A w \in Workers : WF_vars(TimerTerminate(w))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties. *)

TypeOK ==
  /\ preferInline \in BOOLEAN /\ stopped \in BOOLEAN
  /\ inline \in {"ok", "none", "throws"}
  /\ slot \in [SlotIds -> {"none", "failed", "started"} \cup Creating]
  /\ hasFb \in [SlotIds -> BOOLEAN]
  /\ stickyAt \in [SlotIds -> BOOLEAN]
  /\ curF \in [SlotIds -> BOOLEAN]
  /\ fb \in [SlotIds -> {"none", "pending", "made", "settled", "attached", "reported",
                         "discarded"}]
  /\ reported \in [Workers -> 0..2]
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
   every live one has a terminate() scheduled, or is a fallback worker that
   retry has not resumed for yet (it terminates it when it does). *)
StoppedPoolKeepsNoWorker ==
  stopped =>
    \A w \in Workers :
      /\ ~att[w]
      /\ life[w] = "live" => tp[w] \/ (w[2] = "F" /\ fb[w[1]] \in {"made", "settled"})

\* A slot never has two live workers: the failed primary dies before its replacement.
OneWorkerPerSlot == \A i \in SlotIds : ~(life[P(i)] = "live" /\ life[F(i)] = "live")

(* Every failure of a running worker is either replaced or reported, exactly
   once. A worker is replaced only when it fails before its first message
   and was started with a fallback; if the replacement yields no worker while
   the pool runs, the original failure is reported. A failure is dropped,
   unreported, only after stop(). Nothing is reported without a failure. *)
FailureHandled ==
  \A w \in Workers :
    /\ handled[w] = "retried" => w[2] = "P" /\ ~got[w] /\ hasFb[w[1]]
    /\ handled[w] = "reported" => reported[w] = 1
    /\ handled[w] = "retried" => (reported[w] = 1 <=> fb[w[1]] = "reported")
    /\ handled[w] = "dropped" => stopped /\ reported[w] = 0
    /\ handled[w] = "" => reported[w] = 0

(* Once a fallback was needed, preferInline stays set, and every later
   createWorker uses the inline worker directly when one exists. *)
PreferInlineSticky ==
  /\ (\E i \in SlotIds : fb[i] # "none") => preferInline
  /\ \A i \in SlotIds :
       slot[i] \in {"made", "created", "started"} /\ stickyAt[i] /\ inline = "ok"
         => ~hasFb[i]

Safety ==
  /\ NoEventAfterStop /\ NoCommandAfterStop /\ StoppedPoolKeepsNoWorker
  /\ OneWorkerPerSlot /\ FailureHandled /\ PreferInlineSticky

\* Liveness: a stopped pool leaves no live worker.
StoppedPoolLeavesNoLiveWorker ==
  stopped ~> \A w \in Workers : life[w] # "live"

\* Liveness: a replaced worker's slot ends with its fallback, a report, or a stop.
ReplacementResolves ==
  \A i \in SlotIds :
    (fb[i] = "pending") ~> (att[F(i)] \/ reported[P(i)] > 0 \/ stopped)

-----------------------------------------------------------------------------
(* Inductive invariant, checked by Apalache: Init => IndInv and
   IndInv /\ Next => IndInv' (IndInv includes Safety). SlotShape and
   WorkerShape say what each slot and worker record looks like at each point.
   No action reads `out`, so the step check starts from IndInvStart
   (out = <<>>): a state's successors don't depend on its `out`. *)

\* Bounds for the Apalache checks.
ConstInit ==
  /\ Slots = 3
  /\ InlineChoices = {"ok", "none", "throws"} /\ PreferChoices = BOOLEAN

SlotShape(i) ==
  /\ \A j \in SlotIds : j < i /\ slot[i] # "none" => slot[j] = "started"
  /\ slot[i] \in {"none", "calling", "failed"} =>
       /\ life[P(i)] = "none" /\ handled[P(i)] = "" /\ ~got[P(i)] /\ ~tp[P(i)]
  /\ slot[i] # "started" =>
       /\ fb[i] = "none" /\ ~curF[i] /\ ~att[P(i)] /\ ~cmd[P(i)]
       /\ life[F(i)] = "none" /\ ~att[F(i)] /\ ~cmd[F(i)] /\ handled[F(i)] = ""
       /\ ~got[F(i)] /\ ~tp[F(i)]
  /\ slot[i] \in Creating => ~stopped
  /\ slot[i] = "failed" => stickyAt[i] /\ inline = "throws"
  /\ slot[i] \in {"made", "created", "started"} =>
       /\ hasFb[i] = ~(stickyAt[i] /\ inline = "ok")
       /\ ~(stickyAt[i] /\ inline = "throws")
  /\ slot[i] \in {"made", "created"} => life[P(i)] = "live"
  /\ slot[i] = "started" => cmd[P(i)]
  /\ (fb[i] = "none") = (handled[P(i)] # "retried")
  /\ fb[i] # "none" => life[P(i)] = "dead" /\ ~att[P(i)] /\ preferInline /\ hasFb[i]
  /\ fb[i] \in {"none", "pending", "reported"} => life[F(i)] = "none"
  /\ fb[i] \in {"made", "settled"} =>
       /\ life[F(i)] = (IF inline = "ok" THEN "live" ELSE "none")
       /\ ~att[F(i)] /\ ~tp[F(i)]
  /\ fb[i] = "made" => inline = "ok"
  /\ fb[i] = "discarded" => life[F(i)] # "live"
  /\ curF[i] = (fb[i] = "attached")
  /\ curF[i] = cmd[F(i)]
  /\ fb[i] = "attached" => inline = "ok" /\ life[F(i)] # "none"
  /\ fb[i] = "reported" => inline # "ok"
  /\ life[F(i)] = "live" => curF[i] \/ fb[i] \in {"made", "settled"}
  /\ reported[P(i)] = IF handled[P(i)] = "reported" \/ fb[i] = "reported" THEN 1 ELSE 0
  /\ reported[F(i)] = IF handled[F(i)] = "reported" THEN 1 ELSE 0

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
  /\ inline \in InlineChoices
  /\ stopped => \A i \in SlotIds : slot[i] \notin Creating
  /\ \A i \in SlotIds : SlotShape(i)
  /\ \A w \in Workers : WorkerShape(w)

IndInv == StateInv /\ Safety

IndInvStart == StateInv /\ out = <<>> /\ Safety

-----------------------------------------------------------------------------
(* Reachability witnesses: each must be VIOLATED (the situation occurs). *)

W_StopDuringPendingFallback == ~\E i \in SlotIds : stopped /\ fb[i] = "pending"
W_FallbackAfterStopTerminated ==
  ~\E i \in SlotIds : fb[i] = "discarded" /\ life[F(i)] = "dead" /\ ~cmd[F(i)]
W_QueuedMessageDropped == ~(Len(out) = 1 /\ out[1].k = "msg")
W_ErrorDroppedAfterStop == ~\E w \in Workers : handled[w] = "dropped"
W_ErrorAfterMessageReported ==
  ~\E w \in Workers : handled[w] = "reported" /\ got[w]
W_FallbackRuns == ~\E i \in SlotIds : att[F(i)] /\ got[F(i)]
W_NoInlineReported == ~\E i \in SlotIds : fb[i] = "reported" /\ inline = "none"
W_FallbackThrewReported ==
  ~\E i \in SlotIds : fb[i] = "reported" /\ inline = "throws"
W_CreateRejected == ~\E i \in SlotIds : slot[i] = "failed"
W_CreateDuringPendingFallback ==
  ~\E i, j \in SlotIds : fb[j] = "pending" /\ slot[i] = "made" /\ stickyAt[i]
W_StickyInlineSlot ==
  ~\E i, j \in SlotIds :
     j < i /\ fb[j] # "none" /\ stickyAt[i] /\ inline = "ok"
     /\ slot[i] = "started" /\ ~hasFb[i]
=============================================================================
