------------------------------ MODULE EngineRun ------------------------------
(***************************************************************************)
(* Run lifecycle of SpeedTestEngine.                                       *)
(*                                                                         *)
(*   packages/core/src/engine/SpeedTestEngine.ts  run, settleRun,          *)
(*       failSelection, stop, runThroughput, runUploadWithRuntimeFallback, *)
(*       enterPhase                                                        *)
(*   packages/core/src/engine/lifecycle.ts        RunActiveError,          *)
(*       runningState, settledState, errorState                            *)
(*   packages/core/src/engine/runHelpers.ts       resolveRunTransports,    *)
(*       buildFailureOutcome (partial results)                             *)
(*   packages/core/src/engine/phases.ts           DeterministicPhaseAdapter*)
(*   packages/core/src/engine/eventBus.ts         synchronous dispatch     *)
(*                                                                         *)
(* JavaScript runs one task at a time, so the interleaving points are the  *)
(* awaits in run(): every action below is one synchronous slice of run(),  *)
(* or a call from outside (run(), stop(), an adapter callback). A listener *)
(* that calls run() or stop() during dispatch is the same as that call     *)
(* arriving right after the emitting action.                               *)
(*                                                                         *)
(* Every action emits its observable output in `out`: the events the       *)
(* engine dispatches and the calls and promise settlements a caller sees.  *)
(* Trace validation (EngineTrace.tla) matches recorded runs of the real    *)
(* engine against these outputs.                                           *)
(*                                                                         *)
(* Abstractions: an adapter phase (or the worker phase it stands for) ends *)
(* in success or failure at any time, aborted or not; idle latency has no  *)
(* fallback. Failed probes settle before the first selected phase.        *)
(* EngineTrace expands successful probes into worker assignments. Byte   *)
(* EngineTrace also refines worker settlements with receipt inputs,       *)
(* the counting source and the throughput stopping rule.                    *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS
  \* @type: Int;
  MaxCalls,        \* run() calls in a behaviour, rejected ones included
  \* @type: Set(Bool);
  FetchChoices,    \* capabilities.fetchRequestStreaming values to explore
  \* @type: Set(Bool);
  XhrChoices,      \* capabilities.xhrUpload values to explore
  \* @type: Set(Bool);
  FallbackChoices, \* config.test.upload.allowFallback values to explore
  \* @type: Set(Str);
  EmitChoices      \* adapter callbacks to explore (EmitKinds)

\* After the first receipt, a third consecutive failure ends polling for this
\* phase. A poll that runs out three timeouts fails as three failures would.
\* @type: (Set(Int), Set(Int), Int) => Bool;
ReceiptFailure(errors, timeouts, i) ==
  \/ i \in timeouts
  \/ i >= 3 /\ i \in errors /\ i-1 \in errors /\ i-2 \in errors

\* Once falling, stability cannot finish the phase before the cap. A phase
\* extended past its normal end (budget or cap) while its rate moved, its line
\* paused or its upload receipts were filling a block ignores both until that
\* settles, its line goes silent or the extension deadline
\* passes (`held`), and
\* then reports the cap.
\* @type: (Bool, Bool, Bool, Bool, Bool, Bool, Bool) => Str;
StopReason(limited, budget, capped, falling, stable, extended, held) ==
  CASE limited -> "dataLimit"
    [] extended /\ held -> IF falling THEN "trend" ELSE "cap"
    [] extended -> IF stable /\ ~falling THEN "stable" ELSE ""
    [] budget -> "budget"
    [] capped -> IF falling THEN "trend" ELSE "cap"
    [] stable /\ ~falling -> "stable"
    [] OTHER -> ""

Runs == 1..MaxCalls
Throughput == {"download", "upload"}
RunPhases == {"idle-latency", "download", "upload"}
\* RUN_PHASES order in config/selection.ts, then "finalize".
Rank(p) == CASE p = "idle-latency" -> 1 [] p = "download" -> 2
             [] p = "upload" -> 3 [] OTHER -> 4
\* A selection that normalizeTestSelection rejects (failSelection).
Invalid == {"invalid"}
Selections == ((SUBSET RunPhases) \ {{}}) \cup {Invalid}
Running == {"started", "phase", "final"}

(* @typeAlias: obs = { k: Str, r: Int, p: Str, a: Int, ps: Set(Str) }; *)
EngineRun_aliases == TRUE

\* @type: (Str, Int, Str) => $obs;
Obs(k, r, p) == [k |-> k, r |-> r, p |-> p, a |-> 0, ps |-> {}]

VARIABLES
  \* @type: Str;
  status,     \* SpeedTestState.status
  \* @type: Int;
  active,     \* run whose controller is activeController; 0 for null
  \* @type: Int;
  calls,      \* run() calls so far
  \* @type: Bool;
  sticky,     \* fetchUploadFailure !== null
  \* @type: Bool;
  fetchOk,    \* capabilities.fetchRequestStreaming (fixed per engine)
  \* @type: Bool;
  xhrOk,      \* capabilities.xhrUpload
  \* @type: Bool;
  allowFb,    \* config.test.upload.allowFallback
  \* @type: Int -> Str;
  pc,         \* "idle" | "rejecting" | "rejected" | Running | "settled" | "returned"
  \* @type: Int -> Set(Str);
  sel,        \* the run's normalized selection
  \* @type: Int -> Set(Str);
  entered,    \* phases (and "finalize") the run emitted phase-start for
  \* @type: Int -> Set(Str);
  done,       \* phases whose transfer finished, with or without a value
  \* @type: Int -> Set(Str);
  miss,       \* done directions without a value (diagnostics.unmeasured)
  \* @type: Int -> Str;
  cur,        \* phase the run is awaiting ("" when none)
  \* @type: Int -> Int;
  attempt,    \* adapter calls made for cur (2 after the upload fallback)
  \* @type: Int -> Bool;
  ab,         \* the run's AbortController is aborted
  \* @type: Int -> Str;
  tr,         \* upload transport of the current attempt: "fetch" | "xhr" | "none"
  \* @type: Int -> Str;
  tr0,        \* upload transport the run started with
  \* @type: Int -> Bool;
  stickyAt,   \* sticky when the run started
  \* @type: Int -> Int;
  resets,     \* phase-reset events of the run
  \* @type: Int -> Int;
  terms,      \* terminal (result/error) events of the run
  \* @type: Int -> Str;
  outc,       \* settled status: "" | "complete" | "error" | "aborted"
  \* @type: Int -> Set(Str);
  partial,    \* phases with a value in the returned PartialResult
  \* @type: Seq($obs);
  out         \* what this step made observable

engine == <<status, active, calls, sticky, fetchOk, xhrOk, allowFb>>
runVars == <<pc, sel, entered, done, miss, cur, attempt, ab, tr, tr0, stickyAt, resets,
             terms, outc, partial>>
vars == <<engine, runVars, out>>

IsRunning(r) == pc[r] \in Running
\* Emit callbacks handed to the adapter so far: <<run, phase, attempt>>.
Sinks ==
  {s \in Runs \X RunPhases \X {1, 2} :
     \/ s[3] = 1 /\ s[2] \in entered[s[1]]
     \/ s[3] = 2 /\ s[2] = "upload" /\ resets[s[1]] > 0
     \* ReturnedSinks: whatever that run may have been handed
     \/ pc[s[1]] = "returned" /\ (s[3] = 2 => s[2] = "upload")}
Open(r, p, a) == pc[r] = "phase" /\ cur[r] = p /\ attempt[r] = a
TerminalKinds == {"result", "error"}
EventKinds == {"start", "phase-start", "phase-complete", "phase-reset",
               "sample", "window", "latency-sample", "result", "error"}
\* The adapter callbacks: PhaseEventSink's sample, window and latency.
\* The TLC/TLA-ts models explore one representative kind (EmitChoices) because
\* all kinds share one gate, Open; if a kind gets its own gate, widen EmitChoices.
\* Trace validation and Apalache take every kind.
EmitKinds == {"emit-sample", "emit-window", "emit-latency"}
\* The callbacks an adapter call gets: PhaseEventSink, or idle latency's emit.
CallbacksOf(p) == IF p = "idle-latency" THEN {"emit-latency"} ELSE EmitKinds
\* The event a forwarded callback dispatches.
EventOf(k) == CASE k = "emit-sample" -> "sample" [] k = "emit-window" -> "window"
               [] OTHER -> "latency-sample"

\* resolveRunTransports with transport "auto", for the upload of a run.
UploadTransport ==
  IF fetchOk /\ ~(sticky /\ xhrOk) THEN "fetch" ELSE IF xhrOk THEN "xhr" ELSE "none"

\* The next phase run() enters: the first selected phase not yet started.
NextPhase(r) ==
  LET todo == sel[r] \ entered[r]
  IN CASE "idle-latency" \in todo -> "idle-latency"
       [] "download" \in todo -> "download"
       [] "upload" \in todo -> "upload"
       [] OTHER -> "finalize"

Init ==
  /\ status = "idle" /\ active = 0 /\ calls = 0 /\ sticky = FALSE
  /\ fetchOk \in FetchChoices /\ xhrOk \in XhrChoices /\ allowFb \in FallbackChoices
  /\ pc = [r \in Runs |-> "idle"]
  /\ sel = [r \in Runs |-> {}]
  /\ entered = [r \in Runs |-> {}]
  /\ done = [r \in Runs |-> {}]
  /\ miss = [r \in Runs |-> {}]
  /\ cur = [r \in Runs |-> ""]
  /\ attempt = [r \in Runs |-> 0]
  /\ ab = [r \in Runs |-> FALSE]
  /\ tr = [r \in Runs |-> "none"]
  /\ tr0 = [r \in Runs |-> "none"]
  /\ stickyAt = [r \in Runs |-> FALSE]
  /\ resets = [r \in Runs |-> 0]
  /\ terms = [r \in Runs |-> 0]
  /\ outc = [r \in Runs |-> ""]
  /\ partial = [r \in Runs |-> {}]
  /\ out = <<>>

(* settleRun: release the engine and record the terminal state, then emit
   result/error. failSelection settles the same way without a start. *)
SettleState(r, kind, keep) ==
  /\ status' = kind
  /\ active' = 0
  /\ pc' = [pc EXCEPT ![r] = "settled"]
  /\ outc' = [outc EXCEPT ![r] = kind]
  /\ terms' = [terms EXCEPT ![r] = @ + 1]
  /\ partial' = [partial EXCEPT ![r] = IF kind = "complete" THEN {} ELSE keep]

\* The finished phases that have a value.
Valued(r) == done[r] \ miss[r]

\* A result names the phases it has a value for.
Terminal(r, kind) ==
  IF kind = "complete" THEN [Obs("result", r, kind) EXCEPT !.ps = Valued(r)]
  ELSE Obs("error", r, kind)

Settle(r, kind, keep) == SettleState(r, kind, keep) /\ out' = <<Terminal(r, kind)>>

\* A failure while the run's controller is aborted settles as "aborted".
Fail(r, keep) == Settle(r, IF ab[r] THEN "aborted" ELSE "error", keep)

(* run(): rejected with RunActiveError while a run is active (delivered later,
   as a promise rejection); failSelection for an invalid selection; otherwise
   install the controller, enter runningState and emit "start". *)
Call(s) ==
  LET r == calls + 1 IN
  /\ calls < MaxCalls
  /\ calls' = r
  /\ UNCHANGED <<sticky, fetchOk, xhrOk, allowFb>>
  /\ IF status = "running"
     THEN /\ pc' = [pc EXCEPT ![r] = "rejecting"]
          /\ out' = <<[Obs("call", r, "") EXCEPT !.ps = s]>>
          /\ UNCHANGED <<status, active, sel, entered, done, miss, cur, attempt, ab, tr,
                         tr0, stickyAt, resets, terms, outc, partial>>
     ELSE IF s = Invalid
     THEN /\ SettleState(r, "error", {})
          /\ out' = <<[Obs("call", r, "") EXCEPT !.ps = s], Terminal(r, "error")>>
          /\ UNCHANGED <<sel, entered, done, miss, cur, attempt, ab, tr, tr0, stickyAt, resets>>
     ELSE /\ status' = "running"
          /\ active' = r
          /\ pc' = [pc EXCEPT ![r] = "started"]
          /\ sel' = [sel EXCEPT ![r] = s]
          /\ tr' = [tr EXCEPT ![r] = UploadTransport]
          /\ tr0' = [tr0 EXCEPT ![r] = UploadTransport]
          /\ stickyAt' = [stickyAt EXCEPT ![r] = sticky]
          /\ out' = <<[Obs("call", r, "") EXCEPT !.ps = s], Obs("start", r, "")>>
          /\ UNCHANGED <<entered, done, miss, cur, attempt, ab, resets, terms, outc, partial>>

\* The RunActiveError rejection reaches the caller.
Reject(r) ==
  /\ pc[r] = "rejecting"
  /\ pc' = [pc EXCEPT ![r] = "rejected"]
  /\ out' = <<Obs("rejected", r, "")>>
  /\ UNCHANGED <<engine, sel, entered, done, miss, cur, attempt, ab, tr, tr0, stickyAt,
                 resets, terms, outc, partial>>

\* The engine calling the adapter: runIdleLatency or runPhase (attempt a).
Invoke(r, p, a) == [Obs("invoke", r, p) EXCEPT !.a = a]

\* The preflight check failed before the first selected phase.
NoTargets(r) ==
  /\ pc[r] = "started" /\ ~ab[r]
  /\ entered[r] = {}
  /\ ("upload" \in sel[r] => tr[r] # "none")
  /\ SettleState(r, "error", Valued(r))
  /\ out' = <<Obs("target-unreachable", r, ""), Terminal(r, "error")>>
  /\ UNCHANGED <<calls, sticky, fetchOk, xhrOk, allowFb, sel, entered, done, miss,
                 cur, attempt, ab, tr, tr0, stickyAt, resets>>

(* After "start" or a phase-complete: throwIfAborted, then (right after
   "start") resolveRunTransports, which throws when upload is selected and no
   upload transport is supported; then enterPhase, which checks the signal and
   emits phase-start, and the adapter call ("invoke", attempt 1). *)
Advance(r) ==
  LET p == NextPhase(r) IN
  /\ pc[r] = "started"
  /\ UNCHANGED <<sticky, fetchOk, xhrOk, allowFb, calls>>
  /\ IF ab[r] \/ (entered[r] = {} /\ "upload" \in sel[r] /\ tr[r] = "none")
     THEN /\ Fail(r, Valued(r))
          /\ UNCHANGED <<sel, entered, done, miss, cur, attempt, ab, tr, tr0, stickyAt,
                         resets>>
     ELSE /\ entered' = [entered EXCEPT ![r] = @ \cup {p}]
          /\ out' = <<Obs("phase-start", r, p)>>
                    \o (IF p = "finalize" THEN <<>> ELSE <<Invoke(r, p, 1)>>)
          /\ IF p = "finalize"
             THEN /\ pc' = [pc EXCEPT ![r] = "final"]
                  /\ UNCHANGED <<cur, attempt>>
             ELSE /\ pc' = [pc EXCEPT ![r] = "phase"]
                  /\ cur' = [cur EXCEPT ![r] = p]
                  /\ attempt' = [attempt EXCEPT ![r] = 1]
          /\ UNCHANGED <<status, active, sel, done, miss, ab, tr, tr0, stickyAt, resets,
                         terms, outc, partial>>

\* The adapter settling run r's call in flight ("ok", "fail", "fail-partial").
Settlement(r, kind) == [Obs(kind, r, cur[r]) EXCEPT !.a = attempt[r]]

(* The adapter call for cur[r] resolves (observed first), and the engine
   emits phase-complete. A successful xhr retry after the runtime fallback
   makes later runs start on xhr.
   A direction can transfer data but have no reliable rate ("unmeasured"):
   its phase-complete carries no value (a = 1) and the run goes on, unless
   that leaves no selected direction with a value (requireMeasured). *)
PhaseComplete(r, kind) ==
  LET p == cur[r]
      missed == IF kind = "unmeasured" THEN {p} ELSE {}
      none == missed # {} /\ sel[r] \cap Throughput \subseteq miss[r] \cup missed
      failed == IF ab[r] THEN "aborted" ELSE "error"
  IN
  /\ pc[r] = "phase"
  /\ miss' = [miss EXCEPT ![r] = @ \cup missed]
  /\ done' = [done EXCEPT ![r] = @ \cup {cur[r]}]
  /\ cur' = [cur EXCEPT ![r] = ""]
  /\ sticky' = (sticky \/ (cur[r] = "upload" /\ resets[r] > 0))
  /\ UNCHANGED <<calls, fetchOk, xhrOk, allowFb, sel, entered, attempt, ab, tr,
                 tr0, stickyAt, resets>>
  /\ IF none
     THEN /\ SettleState(r, failed, Valued(r))
          /\ out' = <<Settlement(r, kind), Terminal(r, failed)>>
     ELSE /\ pc' = [pc EXCEPT ![r] = "started"]
          /\ out' = <<Settlement(r, kind),
                      [Obs("phase-complete", r, p) EXCEPT !.a = Cardinality(missed)]>>
          /\ UNCHANGED <<status, active, terms, outc, partial>>

PhaseOk(r) == PhaseComplete(r, "ok")

\* The server's counts of a slow direction gave out or carried too little. The
\* transfer worked, so it isn't a failure and an upload isn't retried.
PhaseUnmeasured(r) ==
  /\ cur[r] \in Throughput
  /\ PhaseComplete(r, "unmeasured")

\* Even a short warmup window yields a result when the byte limit ends a phase.
PhaseLimit(r) ==
  /\ cur[r] \in Throughput /\ ~ab[r]
  /\ PhaseComplete(r, "limit")

(* The adapter call rejects (observed first, with or without partial data).
   A fetch-stream upload that fails while the run is not aborted falls back
   to xhr-chunked once (phase-reset, then the retry's adapter call); anything
   else fails
   the run, keeping completed phases and the failed throughput phase's
   partial data when the error carries it. *)
PhaseFail(r, withPartial) ==
  LET p == cur[r]
      settled == Settlement(r, IF withPartial THEN "fail-partial" ELSE "fail")
      kind == IF ab[r] THEN "aborted" ELSE "error"
  IN
  /\ pc[r] = "phase"
  /\ withPartial => p \in Throughput
  /\ UNCHANGED <<calls, sticky, fetchOk, xhrOk, allowFb>>
  /\ IF p = "upload" /\ ~ab[r] /\ tr[r] = "fetch" /\ allowFb /\ xhrOk
     THEN /\ tr' = [tr EXCEPT ![r] = "xhr"]
          /\ resets' = [resets EXCEPT ![r] = @ + 1]
          /\ attempt' = [attempt EXCEPT ![r] = 2]
          /\ out' = <<settled, Obs("phase-reset", r, p), Invoke(r, p, 2)>>
          /\ UNCHANGED <<status, active, pc, sel, entered, done, miss, cur, ab, tr0,
                         stickyAt, terms, outc, partial>>
     ELSE /\ SettleState(r, kind, Valued(r) \cup (IF withPartial THEN {p} ELSE {}))
          /\ out' = <<settled, Terminal(r, kind)>>
          /\ UNCHANGED <<sel, entered, done, miss, cur, attempt, ab, tr, tr0, stickyAt,
                         resets>>

\* A failure the upload fallback cannot fix: a transport failure can coincide
\* with the last byte report, and an exhausted budget precludes a second attempt.
FailedAtLimit(r) ==
  /\ pc[r] = "phase" /\ cur[r] \in Throughput /\ ~ab[r]
  /\ SettleState(r, "error", Valued(r))
  /\ out' = <<Settlement(r, "fail-at-limit"), Terminal(r, "error")>>
  /\ UNCHANGED <<calls, sticky, fetchOk, xhrOk, allowFb, sel, entered, done, miss,
                 cur, attempt, ab, tr, tr0, stickyAt, resets>>

\* After phase-start "finalize": build the result, throwIfAborted, settle.
Finish(r) ==
  /\ pc[r] = "final"
  /\ IF ab[r] THEN Fail(r, Valued(r)) ELSE Settle(r, "complete", {})
  /\ UNCHANGED <<calls, sticky, fetchOk, xhrOk, allowFb, sel, entered, done, miss, cur,
                 attempt, ab, tr, tr0, stickyAt, resets>>

(* run()'s promise resolves with the outcome. Nothing reads a returned run's
   record again, so it is reset to keep the state space small; its adapter
   callbacks stay callable (ReturnedSinks). *)
Return(r) ==
  /\ pc[r] = "settled"
  /\ pc' = [pc EXCEPT ![r] = "returned"]
  \* run() resolves with the settled outcome: complete, aborted or error.
  /\ out' = <<[Obs("returned", r, outc[r]) EXCEPT !.ps = partial[r]]>>
  /\ sel' = [sel EXCEPT ![r] = {}]
  /\ entered' = [entered EXCEPT ![r] = {}]
  /\ cur' = [cur EXCEPT ![r] = ""]
  /\ done' = [done EXCEPT ![r] = {}]
  /\ miss' = [miss EXCEPT ![r] = {}]
  /\ attempt' = [attempt EXCEPT ![r] = 0]
  /\ ab' = [ab EXCEPT ![r] = FALSE]
  /\ tr' = [tr EXCEPT ![r] = "none"]
  /\ tr0' = [tr0 EXCEPT ![r] = "none"]
  /\ stickyAt' = [stickyAt EXCEPT ![r] = FALSE]
  /\ resets' = [resets EXCEPT ![r] = 0]
  /\ outc' = [outc EXCEPT ![r] = ""]
  /\ partial' = [partial EXCEPT ![r] = {}]
  /\ UNCHANGED <<engine, terms>>

\* stop(): abort the active run's controller; a no-op with none.
Stop ==
  /\ ab' = IF active = 0 THEN ab ELSE [ab EXCEPT ![active] = TRUE]
  /\ out' = <<Obs("stop", 0, "")>>
  /\ UNCHANGED <<engine, pc, sel, entered, done, miss, cur, attempt, tr, tr0, stickyAt,
                 resets, terms, outc, partial>>

(* An adapter calls one of the callbacks it was given (sample, window or
   latency), at any time. runThroughput and runIdleLatency only forward them
   while that adapter call is in flight. *)
\* @type: (<<Int, Str, Int>>, Str) => Bool;
Emit(s, k) ==
  LET r == s[1] p == s[2] a == s[3] IN
  /\ k \in CallbacksOf(p)
  /\ out' = <<[Obs(k, r, p) EXCEPT !.a = a]>>
            \o (IF Open(r, p, a) THEN <<Obs(EventOf(k), r, p)>> ELSE <<>>)
  /\ UNCHANGED <<engine, runVars>>

Next ==
  \/ \E s \in Selections : Call(s)
  \/ Stop
  \/ \E s \in Sinks : \E k \in EmitChoices : Emit(s, k)
  \/ \E r \in Runs :
       \/ NoTargets(r) \/ PhaseLimit(r) \/ PhaseUnmeasured(r) \/ FailedAtLimit(r)
       \/ Reject(r) \/ Advance(r) \/ PhaseOk(r) \/ Finish(r) \/ Return(r)
       \/ \E w \in BOOLEAN : PhaseFail(r, w)

(* Adapters eventually settle their calls (they observe the abort signal),
   and the engine's own continuations eventually run. Callers are not
   assumed to call run() or stop(). *)
Fairness ==
  \A r \in Runs :
    /\ WF_vars(Reject(r)) /\ WF_vars(Advance(r)) /\ WF_vars(Finish(r))
    /\ WF_vars(Return(r))
    /\ WF_vars(PhaseOk(r) \/ \E w \in BOOLEAN : PhaseFail(r, w))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties. *)

TypeOK ==
  /\ status \in {"idle", "running", "complete", "error", "aborted"}
  /\ active \in 0..MaxCalls /\ calls \in 0..MaxCalls
  /\ sticky \in BOOLEAN /\ fetchOk \in BOOLEAN /\ xhrOk \in BOOLEAN
  /\ allowFb \in BOOLEAN
  /\ pc \in [Runs -> {"idle", "rejecting", "rejected", "settled", "returned"} \cup Running]
  /\ sel \in [Runs -> SUBSET (RunPhases \cup Invalid)]
  /\ done \in [Runs -> SUBSET RunPhases]
  /\ miss \in [Runs -> SUBSET Throughput]
  /\ cur \in [Runs -> RunPhases \cup {""}]
  /\ attempt \in [Runs -> 0..2]
  /\ ab \in [Runs -> BOOLEAN]
  /\ tr \in [Runs -> {"fetch", "xhr", "none"}]
  /\ tr0 \in [Runs -> {"fetch", "xhr", "none"}]
  /\ stickyAt \in [Runs -> BOOLEAN]
  /\ resets \in [Runs -> 0..1]
  /\ terms \in [Runs -> 0..1]
  /\ outc \in [Runs -> {"", "complete", "error", "aborted"}]
  /\ partial \in [Runs -> SUBSET RunPhases]

\* Exhaust the finite inputs to both guards used by EngineTrace.
ReceiptFallback == calls = 0 =>
  \A errors, timeouts \in SUBSET (1..4) :
    errors \cap timeouts = {} =>
      (ReceiptFailure(errors,timeouts,4) <=> (4 \in timeouts \/ (2..4) \subseteq errors))

StopPriority == calls = 0 =>
  \A limit, budget, cap, trend, stable, ext, held \in BOOLEAN :
    LET reason == StopReason(limit,budget,cap,trend,stable,ext,held)
        \* The normal end, or the end of an extension.
        ends == IF ext THEN held ELSE ~budget /\ cap
        running == IF ext THEN ~held ELSE ~budget /\ ~cap
    IN
      /\ (reason = "dataLimit") <=> limit
      /\ (reason = "budget") <=> (~limit /\ ~ext /\ budget)
      /\ (reason = "stable") <=> (~limit /\ running /\ ~trend /\ stable)
      /\ (reason = "trend") <=> (~limit /\ ends /\ trend)
      /\ (reason = "cap") <=> (~limit /\ ends /\ ~trend)
      /\ (reason = "") <=> (~limit /\ running /\ (trend \/ ~stable))

\* The engine never has two runs in flight; a second run() is rejected.
SingleActiveRun ==
  /\ \A r1, r2 \in Runs : IsRunning(r1) /\ IsRunning(r2) => r1 = r2
  /\ \A r \in Runs : IsRunning(r) <=> (active = r /\ status = "running")

(* Every run settles at most once, and every event belongs to a live run: a
   terminal event only from the run it settles, and nothing from a run after
   it settled or from a rejected call. *)
OneTerminalPerRun ==
  /\ \A r \in Runs : terms[r] <= 1
  /\ \A i \in DOMAIN out :
       out[i].k \in EventKinds =>
         IF out[i].k \in TerminalKinds
         THEN pc[out[i].r] = "settled" /\ terms[out[i].r] = 1
         ELSE IsRunning(out[i].r)

(* A run releases the engine before it publishes result/error, so a listener
   can start the next run from that event. *)
ReleasedBeforeTerminal ==
  \A i \in DOMAIN out :
    out[i].k \in TerminalKinds => status # "running" /\ active # out[i].r

\* A stopped run never succeeds; it settles as "aborted".
StoppedRunNeverSucceeds ==
  \A r \in Runs : ab[r] /\ outc[r] # "" => outc[r] = "aborted"

(* Only selected phases start, and a phase starts only after every selected
   phase before it in RUN_PHASES order completed; finalize, and so success,
   only after all of them did. *)
PhaseOrder ==
  \A r \in Runs :
    /\ entered[r] \subseteq sel[r] \cup {"finalize"}
    /\ \A p \in entered[r], q \in sel[r] : Rank(q) < Rank(p) => q \in done[r]
    /\ outc[r] = "complete" => sel[r] \subseteq done[r]

(* The runtime upload fallback happens at most once per run, only from a
   fetch-stream upload, never once the run is stopped. *)
FallbackSound ==
  /\ \A r \in Runs : resets[r] > 0 => tr0[r] = "fetch" /\ tr[r] = "xhr"
  /\ \A i \in DOMAIN out : out[i].k = "phase-reset" => ~ab[out[i].r]

(* Later runs skip fetch-stream only after an xhr retry worked, and then
   always do. *)
StickyFallback ==
  \A r \in Runs : stickyAt[r] /\ xhrOk /\ pc[r] # "idle" => tr0[r] = "xhr"

\* Action property: sticky is set only when an xhr retry completes the upload.
StickyOnlyAfterRetryWorked ==
  [][~sticky /\ sticky' => \E r \in Runs : resets[r] > 0 /\ "upload" \in done'[r]]_vars

(* An adapter callback is dispatched only while its own adapter call is in
   flight: nothing from a finished phase or a failed upload attempt. *)
EmitOnlyWhileOpen ==
  Len(out) = 2 /\ out[1].k \in EmitKinds =>
    LET r == out[1].r IN
    pc[r] = "phase" /\ cur[r] = out[1].p /\ attempt[r] = out[1].a

(* A failed run's partial result keeps every completed phase that has a value
   and never names a phase that did not start or has none. *)
PartialSound ==
  \A r \in Runs :
    outc[r] \in {"error", "aborted"} =>
      /\ Valued(r) \subseteq partial[r]
      /\ partial[r] \subseteq entered[r] \ miss[r]

(* A run goes on, and completes, only while a selected direction has a value or
   can still get one. *)
CompleteHasValue ==
  \A r \in Runs :
    IsRunning(r) \/ outc[r] = "complete" =>
      sel[r] \cap Throughput = {} \/ ~(sel[r] \cap Throughput \subseteq miss[r])

Safety ==
  /\ SingleActiveRun /\ OneTerminalPerRun /\ ReleasedBeforeTerminal
  /\ StoppedRunNeverSucceeds /\ PhaseOrder /\ FallbackSound /\ StickyFallback
  /\ EmitOnlyWhileOpen /\ PartialSound /\ CompleteHasValue

\* Liveness: every started run settles and returns; every rejection arrives.
EveryRunSettles ==
  \A r \in Runs :
    /\ (pc[r] = "started") ~> (pc[r] = "returned")
    /\ (pc[r] = "rejecting") ~> (pc[r] = "rejected")

\* Liveness: stop() during a run ends it.
StopEndsRun == \A r \in Runs : (ab[r] /\ IsRunning(r)) ~> (outc[r] = "aborted")

-----------------------------------------------------------------------------
(* Inductive invariant, checked by Apalache for every state satisfying it,
   reachable or not: Init => IndInv, IndInv /\ Next => IndInv', and
   IndInv => Safety. RunShape says how each run's record looks at each point
   of run(). No action reads `out`, so the step check starts from
   IndInvStart (out = <<>>): the successors of a state are the same whatever
   its `out` was, and their `out` is checked against IndInv. *)

\* Bounds for the Apalache checks.
ConstInit ==
  /\ MaxCalls = 3
  /\ FetchChoices = BOOLEAN /\ XhrChoices = BOOLEAN /\ FallbackChoices = BOOLEAN
  /\ EmitChoices = EmitKinds

\* A run record before run() starts it, after a rejection, or after Return.
Blank(r) ==
  /\ sel[r] = {} /\ entered[r] = {} /\ done[r] = {} /\ miss[r] = {} /\ cur[r] = ""
  /\ attempt[r] = 0 /\ ~ab[r] /\ tr[r] = "none" /\ tr0[r] = "none"
  /\ ~stickyAt[r] /\ resets[r] = 0 /\ outc[r] = "" /\ partial[r] = {}

RunShape(r) ==
  /\ (r > calls) <=> (pc[r] = "idle")
  /\ pc[r] \in {"idle", "rejecting", "rejected", "returned"} => Blank(r)
  /\ terms[r] = (IF pc[r] \in {"settled", "returned"} THEN 1 ELSE 0)
  /\ IsRunning(r) => sel[r] \in Selections \ {Invalid} /\ outc[r] = ""
  /\ pc[r] = "settled" => outc[r] # ""
  /\ done[r] \subseteq entered[r]
  /\ miss[r] \subseteq done[r]
  /\ resets[r] > 0 => "upload" \in entered[r]
  /\ pc[r] = "started" => entered[r] = done[r]
  /\ pc[r] = "phase" =>
       /\ cur[r] \in sel[r] /\ cur[r] \in entered[r] \ done[r]
       /\ entered[r] \ {cur[r]} = done[r]
       /\ attempt[r] = 1 + resets[r]
       /\ resets[r] > 0 => cur[r] = "upload"
  /\ pc[r] = "final" => "finalize" \in entered[r] /\ sel[r] \subseteq done[r]
  /\ pc[r] \in Running \cup {"settled"} =>
       /\ resets[r] = 0 => tr[r] = tr0[r]
       /\ stickyAt[r] /\ xhrOk => tr0[r] = "xhr"
       /\ tr0[r] = "fetch" => fetchOk
  /\ outc[r] = "complete" => partial[r] = {}

StateInv ==
  /\ TypeOK
  /\ entered \in [Runs -> SUBSET (RunPhases \cup {"finalize"})]
  /\ fetchOk \in FetchChoices /\ xhrOk \in XhrChoices /\ allowFb \in FallbackChoices
  /\ (status = "running") = (active # 0)
  /\ \A r \in Runs : RunShape(r)

IndInv == StateInv /\ Safety

IndInvStart == StateInv /\ out = <<>> /\ Safety

-----------------------------------------------------------------------------
(* Reachability witnesses: each must be VIOLATED (the situation occurs). *)

W_RejectedWhileRunning == ~\E r \in Runs : pc[r] = "rejecting"
W_StopDuringFetchUpload ==
  ~\E r \in Runs : Open(r, "upload", 1) /\ tr[r] = "fetch" /\ ab[r]
W_FallbackThenSuccess == ~\E r \in Runs : resets[r] > 0 /\ outc[r] = "complete"
W_RunFromTerminalListener ==
  ~\E r1, r2 \in Runs : pc[r1] = "settled" /\ IsRunning(r2)
W_StopBeforeFirstPhase ==
  ~\E r \in Runs : outc[r] = "aborted" /\ entered[r] = {}
W_LateEmitDropped == ~(Len(out) = 1 /\ out[1].k \in EmitKinds)
W_PartialAfterStop == ~\E r \in Runs : outc[r] = "aborted" /\ partial[r] # {}
W_StickyRun == ~\E r \in Runs : stickyAt[r] /\ pc[r] = "settled"
W_OneDirectionMissing == ~\E r \in Runs : outc[r] = "complete" /\ miss[r] # {}
W_InvalidSelection == ~\E r \in Runs : sel[r] = {} /\ pc[r] = "settled"
=============================================================================
