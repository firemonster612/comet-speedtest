------------------------------- MODULE HookRun -------------------------------
(***************************************************************************)
(* The React hook useSpeedTest, under React 19.                            *)
(*                                                                         *)
(*   packages/core/src/react/useSpeedTest.ts                               *)
(*     useSpeedTest   the engine slot (slotRef, signatureConfig), the      *)
(*                    effect (setup: setState(engine.getState()), view     *)
(*                    reset, engine.subscribe; cleanup: unsubscribe, stop  *)
(*                    the active run with DISPOSED_REASON), start, stop    *)
(*                                                                         *)
(* JavaScript runs one task at a time. The interleaving points are the two *)
(* awaits in start() (the previous engine run settling, then the engine    *)
(* run itself), the engine's own awaits, and whatever the host does        *)
(* between tasks: render, hide or show an <Activity>, unmount, call start  *)
(* or stop. A React commit runs its effects synchronously, so the effect   *)
(* operations it queues (`queue`) run before anything else does.           *)
(*                                                                         *)
(* The engine is the environment. Its behaviour is what formal/engine/     *)
(* checks: one run at a time (run() rejects while running), events only    *)
(* from the active run, result/error emitted before run() resolves, a      *)
(* stopped run settles as aborted. Its events are abstracted to the ones   *)
(* the hook reads: start, sample, latency-sample, phase-reset, result,     *)
(* error. SpeedTestState is abstracted to (status, run).                   *)
(*                                                                         *)
(* Every action records in `out` what it makes observable: the host's      *)
(* inputs, each call the hook makes on the engine, the engine's events and *)
(* settlements, the values start() returns, onStart calls, and (Observe)   *)
(* the rendered view. HookTrace.tla matches recorded runs of the real hook *)
(* against these outputs.                                                  *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS
  \* @type: Int;
  MaxStarts,     \* start() calls in a behaviour
  \* @type: Int;
  MaxEngines,    \* engines the hook may create
  \* @type: Set(Str);
  Keys,          \* (config signature, baseUrl, createEngine) values to render
  \* @type: Set(Bool);
  StrictChoices, \* rendered under <StrictMode>
  \* @type: Set(Bool);
  AutoChoices,   \* the component calls start() from a mount effect
  \* @type: Set(Str);
  EventChoices,  \* engine events to explore (EventKinds)
  \* @type: Set(Str);
  EventPhases    \* phases of those events to explore

HookRuns == 1..MaxStarts
Engines == 1..MaxEngines
Phases == {"download", "upload"}
Settled == {"complete", "error", "aborted"}
EventKinds == {"sample", "latency-sample", "phase-reset"}
Statuses == {"idle", "running"} \cup Settled

(* @typeAlias: obs = { k: Str, e: Int, h: Int, p: Str, a: Int, ps: Set(Int) }; *)
(* @typeAlias: mirror = { e: Int, s: Str, h: Int }; *)
HookRun_aliases == TRUE

\* @type: (Str, Int, Int, Str) => $obs;
Obs(k, e, h, p) == [k |-> k, e |-> e, h |-> h, p |-> p, a |-> 0, ps |-> {}]

VARIABLES
  \* @type: Str;
  mounted,    \* "never" | "yes" | "gone"
  \* @type: Bool;
  visible,    \* not inside a hidden <Activity>
  \* @type: Str;
  key,        \* the key of the latest render's props
  \* @type: Seq(Str);
  queue,      \* effect operations of the commit in progress
  \* @type: Bool;
  strict,     \* rendered under <StrictMode> (fixed)
  \* @type: Bool;
  auto,       \* the component starts from a mount effect (fixed)
  \* @type: Int;
  slot,       \* slotRef.current.engine; 0 before the first render
  \* @type: Int;
  engines,    \* createEngine calls so far
  \* @type: Int -> Str;
  ekey,       \* the key each engine was created for
  \* @type: Int;
  effEng,     \* engine the effect is subscribed to; 0 when cleaned up
  \* @type: Int;
  active,     \* activeRunRef.current, as the start() call that owns it; 0 for null
  \* @type: Int;
  lastRun,    \* lastEngineRunRef.current, as the start() call that made it
  \* @type: Int;
  viewEng,    \* viewEngineRef.current
  \* @type: Int;
  starts,     \* start() calls so far
  \* @type: Int -> Str;
  hpc,        \* "idle" | "waiting" | "running" | "returning" | "returned"
  \* @type: Int -> Int;
  heng,       \* the engine a start() call runs on
  \* @type: Int -> Str;
  hval,       \* what start() returns: "null" | Settled | "threw"
  \* @type: Int -> Bool;
  busy,       \* another start() call was active when it was made (history)
  \* @type: Int -> Int;
  waitOn,     \* the earlier engine run a waiting start() call awaits
  \* @type: Int -> Bool;
  stopReq,    \* activeRun.stopRequested
  \* @type: Int -> Bool;
  stopEarly,  \* stop() was called before its engine run settled (history)
  \* @type: Int -> Bool;
  lis,        \* its run-owned engine.on listeners are attached
  \* @type: Int -> Int;
  onst,       \* onStart calls it made
  \* @type: Int -> Str;
  estat,      \* the engine's SpeedTestState.status
  \* @type: Int -> Int;
  erun,       \* the start() call whose engine run the engine's state names
  \* @type: Int -> Str;
  rpc,        \* its engine run: "none" | "running" | "settled" | "resolved"
              \*   | "rejecting" | "rejected" (RunActiveError)
  \* @type: Int -> Bool;
  rab,        \* its engine run's controller is aborted
  \* @type: Int -> Str;
  rout,       \* how its engine run settled ("" before)
  \* @type: $mirror;
  st,         \* the hook's `state`: engine, status and run it shows
  \* @type: Int;
  result,     \* the run whose `result` is shown; 0 for null
  \* @type: Int;
  error,      \* the run whose `error` is shown
  \* @type: Int;
  partial,    \* the run whose `partial` is shown
  \* @type: Str -> Set(Int);
  samples,    \* runs with a sample of each phase in `samples`
  \* @type: Str -> Set(Int);
  lat,        \* runs with a latency sample of each phase in `latencySamples`
  \* @type: Int;
  owner,      \* the start() call that last reset the view; 0 after an engine reset (history)
  \* @type: Seq($obs);
  out         \* what this step made observable

host == <<mounted, visible, key, queue, strict, auto>>
refs == <<slot, engines, ekey, effEng, active, lastRun, viewEng, starts>>
calls == <<hpc, heng, hval, busy, waitOn, stopReq, stopEarly, lis, onst>>
eng == <<estat, erun, rpc, rab, rout>>
view == <<st, result, error, partial, samples, lat, owner>>
vars == <<host, refs, calls, eng, view, out>>

NoRun == [h \in HookRuns |-> FALSE]
NoSamples == [p \in Phases |-> {}]

Init ==
  /\ mounted = "never" /\ visible = TRUE /\ key = "" /\ queue = <<>>
  /\ strict \in StrictChoices /\ auto \in AutoChoices
  /\ slot = 0 /\ engines = 0 /\ ekey = [e \in Engines |-> ""]
  /\ effEng = 0 /\ active = 0 /\ lastRun = 0 /\ viewEng = 0 /\ starts = 0
  /\ hpc = [h \in HookRuns |-> "idle"] /\ heng = [h \in HookRuns |-> 0]
  /\ hval = [h \in HookRuns |-> ""] /\ busy = NoRun /\ waitOn = [h \in HookRuns |-> 0]
  /\ stopReq = NoRun /\ stopEarly = NoRun /\ lis = NoRun
  /\ onst = [h \in HookRuns |-> 0]
  /\ estat = [e \in Engines |-> "idle"] /\ erun = [e \in Engines |-> 0]
  /\ rpc = [h \in HookRuns |-> "none"] /\ rab = NoRun
  /\ rout = [h \in HookRuns |-> ""]
  /\ st = [e |-> 0, s |-> "idle", h |-> 0]
  /\ result = 0 /\ error = 0 /\ partial = 0
  /\ samples = NoSamples /\ lat = NoSamples /\ owner = 0
  /\ out = <<>>

-----------------------------------------------------------------------------
(* Helpers. *)

\* The six run-owned listeners start() adds (and its finally removes), in order.
\* @type: (Str, Int, Int) => Seq($obs);
Listeners(k, e, h) ==
  <<Obs(k, e, h, "start"), Obs(k, e, h, "sample"), Obs(k, e, h, "latency-sample"),
    Obs(k, e, h, "phase-reset"), Obs(k, e, h, "result"), Obs(k, e, h, "error")>>

\* The effect's engine.subscribe listener: setState(nextState) on every event
\* (window aside, which this abstraction does not change).
\* @type: (Int, Int -> Str, Int -> Int) => $mirror;
Mirror(e, es, er) == IF effEng = e THEN [e |-> e, s |-> es[e], h |-> er[e]] ELSE st

\* setResult(null), setError(null), ... in start() and in the effect.
ClearView ==
  /\ result' = 0 /\ error' = 0 /\ partial' = 0
  /\ samples' = NoSamples /\ lat' = NoSamples

\* engine.stop(): aborts the engine's active run, if any.
StopEngine(e) ==
  rab' = IF estat[e] = "running" THEN [rab EXCEPT ![erun[e]] = TRUE] ELSE rab

(* Promise continuations waiting to run: run() settling, start() resuming
   after an await or returning. JavaScript runs them all before the next task,
   so the host and the adapter act only when there are none (Idle). *)
Microtask ==
  \E h \in HookRuns :
    \/ rpc[h] \in {"settled", "rejecting"}
    \/ hpc[h] = "waiting" /\ rpc[waitOn[h]] \in {"resolved", "rejected"}
    \/ hpc[h] = "running" /\ rpc[h] \in {"resolved", "rejected"}
    \/ hpc[h] = "returning"

Idle == queue = <<>> /\ ~Microtask

(* start(), from the run-owned listeners on: subscribe, engine.run(options)
   (which emits "start" synchronously, so onStart runs inside it, or rejects
   with RunActiveError while the engine runs), lastEngineRunRef, and
   engine.stop() when stop() was called while the run waited. *)
RunEngine(h, e) ==
  /\ lis' = [lis EXCEPT ![h] = TRUE]
  /\ lastRun' = h
  /\ IF estat[e] = "running"
     THEN /\ rpc' = [rpc EXCEPT ![h] = "rejecting"]
          /\ IF stopReq[h] THEN StopEngine(e) ELSE rab' = rab
          /\ UNCHANGED <<estat, erun, onst, st>>
     ELSE /\ rpc' = [rpc EXCEPT ![h] = "running"]
          /\ estat' = [estat EXCEPT ![e] = "running"]
          /\ erun' = [erun EXCEPT ![e] = h]
          /\ rab' = [rab EXCEPT ![h] = stopReq[h]]
          /\ onst' = [onst EXCEPT ![h] = @ + 1]
          /\ st' = Mirror(e, [estat EXCEPT ![e] = "running"], [erun EXCEPT ![e] = h])

\* @type: (Int, Int) => Seq($obs);
RunOut(h, e) ==
  Listeners("on", e, h) \o <<Obs("run", e, h, "")>>
  \o (IF estat[e] = "running" THEN <<>>
      ELSE <<Obs("start", e, h, ""), [Obs("onstart", 0, h, "") EXCEPT !.a = h]>>)
  \o (IF stopReq[h] THEN <<Obs("stop", e, 0, "user")>> ELSE <<>>)

-----------------------------------------------------------------------------
(* start(): null while a run is active; otherwise take ownership, reset the
   view, then wait for the previous engine run on this engine to settle, or
   run now. *)
StartCall ==
  LET h == starts + 1
      e == slot
  IN
  /\ starts < MaxStarts
  /\ starts' = h
  /\ busy' = [busy EXCEPT ![h] = active # 0]
  /\ IF active # 0
     THEN /\ hpc' = [hpc EXCEPT ![h] = "returning"]
          /\ hval' = [hval EXCEPT ![h] = "null"]
          /\ out' = <<Obs("call", 0, h, "")>>
          /\ UNCHANGED <<active, heng, waitOn, lis, lastRun, eng, onst, view>>
     ELSE /\ active' = h
          /\ heng' = [heng EXCEPT ![h] = e]
          /\ ClearView
          /\ owner' = h
          /\ UNCHANGED hval
          /\ IF lastRun # 0 /\ heng[lastRun] = e
             THEN /\ hpc' = [hpc EXCEPT ![h] = "waiting"]
                  /\ waitOn' = [waitOn EXCEPT ![h] = lastRun]
                  /\ out' = <<Obs("call", 0, h, "")>>
                  /\ UNCHANGED <<lis, lastRun, eng, onst, st>>
             ELSE /\ hpc' = [hpc EXCEPT ![h] = "running"]
                  /\ RunEngine(h, e)
                  /\ out' = <<Obs("call", 0, h, "")>> \o RunOut(h, e)
                  /\ UNCHANGED <<waitOn, rout>>
  /\ UNCHANGED <<slot, engines, ekey, effEng, viewEng, stopReq, stopEarly>>

\* The previous engine run settled: run now, or return null if superseded.
Resume(h) ==
  /\ queue = <<>>
  /\ hpc[h] = "waiting"
  /\ rpc[waitOn[h]] \in {"resolved", "rejected"}
  /\ IF active # h
     THEN /\ hpc' = [hpc EXCEPT ![h] = "returning"]
          /\ hval' = [hval EXCEPT ![h] = "null"]
          /\ out' = <<>>
          /\ UNCHANGED <<lis, lastRun, eng, onst, st>>
     ELSE /\ hpc' = [hpc EXCEPT ![h] = "running"]
          /\ RunEngine(h, heng[h])
          /\ out' = RunOut(h, heng[h])
          /\ UNCHANGED <<hval, rout>>
  /\ UNCHANGED <<host, slot, engines, ekey, effEng, active, viewEng,
                 starts, heng, busy, waitOn, stopReq, stopEarly, result, error,
                 partial, samples, lat, owner>>

(* The engine run settled: the current run publishes its outcome; a
   superseded one returns null. The finally removes the listeners and
   releases activeRunRef if this run still owns it. *)
Finish(h) ==
  LET cur == active = h IN
  /\ queue = <<>>
  /\ hpc[h] = "running"
  /\ rpc[h] \in {"resolved", "rejected"}
  /\ hpc' = [hpc EXCEPT ![h] = "returning"]
  /\ lis' = [lis EXCEPT ![h] = FALSE]
  /\ active' = IF cur THEN 0 ELSE active
  /\ hval' = [hval EXCEPT ![h] =
               IF rpc[h] = "rejected" THEN "threw" ELSE IF cur THEN rout[h] ELSE "null"]
  /\ IF rpc[h] = "resolved" /\ cur
     THEN IF rout[h] = "complete"
          THEN /\ result' = h
               /\ UNCHANGED <<error, partial>>
          ELSE /\ error' = h
               /\ partial' = h
               /\ UNCHANGED result
     ELSE UNCHANGED <<result, error, partial>>
  /\ out' = Listeners("off", heng[h], h)
  /\ UNCHANGED <<host, slot, engines, ekey, effEng, lastRun, viewEng,
                 starts, heng, busy, waitOn, stopReq, stopEarly, onst, eng, st,
                 samples, lat, owner>>

(* start()'s promise resolves (or rejects) with what it returned. Later steps
   read only the call's engine and whether its engine run resolved (a later
   start() waits on it), so the rest of its record is cleared to keep the
   state space small. *)
Return(h) ==
  /\ queue = <<>>
  /\ hpc[h] = "returning"
  /\ hpc' = [hpc EXCEPT ![h] = "returned"]
  /\ out' = <<Obs("returned", 0, h, hval[h])>>
  /\ hval' = [hval EXCEPT ![h] = ""]
  /\ busy' = [busy EXCEPT ![h] = FALSE]
  /\ waitOn' = [waitOn EXCEPT ![h] = 0]
  /\ stopReq' = [stopReq EXCEPT ![h] = FALSE]
  /\ stopEarly' = [stopEarly EXCEPT ![h] = FALSE]
  /\ onst' = [onst EXCEPT ![h] = 0]
  /\ rab' = [rab EXCEPT ![h] = FALSE]
  /\ rout' = [rout EXCEPT ![h] = ""]
  /\ UNCHANGED <<host, refs, heng, lis, estat, erun, rpc, view>>

(* stop(): mark the active run (so a run still waiting stops once it starts)
   and stop its engine. *)
UserStop ==
  LET h == active IN
  /\ Idle
  /\ mounted = "yes"
  /\ h # 0
  /\ stopReq' = [stopReq EXCEPT ![h] = TRUE]
  /\ stopEarly' = [stopEarly EXCEPT ![h] = @ \/ rpc[h] \in {"none", "running"}]
  /\ StopEngine(heng[h])
  /\ out' = <<Obs("stop-call", 0, 0, ""), Obs("stop", heng[h], 0, "user")>>
  /\ UNCHANGED <<host, refs, hpc, heng, hval, busy, waitOn, lis, onst, estat, erun,
                 rpc, rout, view>>

-----------------------------------------------------------------------------
(* The engine (environment). *)

(* The engine dispatches one of run h's events to its listeners. The
   run-owned listeners write only while h is the current run. *)
EngEvent(h, k, ph) ==
  LET w == lis[h] /\ active = h IN
  /\ Idle
  /\ rpc[h] = "running"
  /\ samples' = IF ~w THEN samples
                ELSE CASE k = "sample" -> [samples EXCEPT ![ph] = @ \cup {h}]
                       [] k = "phase-reset" -> [samples EXCEPT ![ph] = {}]
                       [] OTHER -> samples
  /\ lat' = IF ~w THEN lat
            ELSE CASE k = "latency-sample" -> [lat EXCEPT ![ph] = @ \cup {h}]
                   [] k = "phase-reset" -> [lat EXCEPT ![ph] = {}]
                   [] OTHER -> lat
  /\ out' = <<Obs(k, heng[h], h, ph)>>
  /\ UNCHANGED <<host, refs, calls, eng, st, result, error, partial, owner>>

(* settleRun: the engine records the terminal state and emits result or
   error. A stopped run settles as aborted. *)
EngSettle(h, kind) ==
  LET e == heng[h]
      w == lis[h] /\ active = h
  IN
  /\ Idle
  /\ rpc[h] = "running"
  /\ kind \in (IF rab[h] THEN {"aborted"} ELSE {"complete", "error"})
  /\ rpc' = [rpc EXCEPT ![h] = "settled"]
  /\ rout' = [rout EXCEPT ![h] = kind]
  /\ estat' = [estat EXCEPT ![e] = kind]
  /\ st' = Mirror(e, [estat EXCEPT ![e] = kind], erun)
  /\ result' = IF w /\ kind = "complete" THEN h ELSE result
  /\ error' = IF w /\ kind # "complete" THEN h ELSE error
  /\ out' = <<Obs(IF kind = "complete" THEN "result" ELSE "error", e, h, kind)>>
  /\ UNCHANGED <<host, refs, calls, erun, rab, partial, samples, lat, owner>>

(* run()'s promise settles: it resolves with the outcome, or rejects with
   RunActiveError when run() was called while the engine ran. A failed run's
   outcome always carries a partial result (buildFailureOutcome); a = 1
   records that. *)
RunSettles(h) ==
  /\ queue = <<>>
  /\ rpc[h] \in {"settled", "rejecting"}
  /\ IF rpc[h] = "settled"
     THEN /\ rpc' = [rpc EXCEPT ![h] = "resolved"]
          /\ out' = <<[Obs("resolved", heng[h], h, rout[h]) EXCEPT
                         !.a = IF rout[h] = "complete" THEN 0 ELSE 1]>>
     ELSE /\ rpc' = [rpc EXCEPT ![h] = "rejected"]
          /\ out' = <<Obs("rejected", heng[h], h, "")>>
  /\ UNCHANGED <<host, refs, calls, estat, erun, rab, rout, view>>

-----------------------------------------------------------------------------
(* The host: renders, <Activity>, unmount, and the effect operations each
   commit runs. StrictMode runs a newly shown component's effects as setup,
   cleanup, setup; a component that starts from a mount effect calls start()
   after each setup of the hook's effect. *)

Once == <<"setup">> \o (IF auto THEN <<"start">> ELSE <<>>)
Reveal == IF strict THEN Once \o <<"cleanup">> \o Once ELSE Once
\* The start() calls in Once and Reveal.
OnceStarts == IF auto THEN 1 ELSE 0
RevealStarts == IF strict THEN 2 * OnceStarts ELSE OnceStarts
\* Bound: the n start() calls a commit makes fit in MaxStarts.
Budget(n) == starts + n <= MaxStarts

\* The render creates an engine (slotRef) for a key it has none for.
Create(k) ==
  /\ engines < MaxEngines
  /\ slot' = engines + 1
  /\ engines' = engines + 1
  /\ ekey' = [ekey EXCEPT ![engines + 1] = k]

Mount(k) ==
  /\ Idle
  /\ mounted = "never"
  /\ mounted' = "yes"
  /\ key' = k
  /\ Create(k)
  /\ queue' = Reveal
  /\ Budget(RevealStarts)
  /\ out' = <<Obs("mount", 0, 0, k), Obs("create", 1, 0, "")>>
  /\ UNCHANGED <<visible, strict, auto, effEng, active, lastRun, viewEng,
                 starts, calls, eng, view>>

(* A render with a new key creates an engine during render, and the commit
   then re-runs the effect for it (once visible). *)
Rerender(k) ==
  /\ Idle
  /\ mounted = "yes"
  /\ key' = k
  /\ k # ekey[slot]
  /\ Create(k)
  /\ queue' = IF visible THEN <<"cleanup">> \o Once ELSE <<>>
  /\ Budget(IF visible THEN OnceStarts ELSE 0)
  /\ out' = <<Obs("render", 0, 0, k), Obs("create", engines + 1, 0, "")>>
  /\ UNCHANGED <<mounted, visible, strict, auto, effEng, active, lastRun, viewEng,
                 starts, calls, eng, view>>

Hide ==
  /\ Idle
  /\ mounted = "yes" /\ visible
  /\ visible' = FALSE
  /\ queue' = <<"cleanup">>
  /\ out' = <<Obs("hide", 0, 0, "")>>
  /\ UNCHANGED <<mounted, key, strict, auto, refs, calls, eng, view>>

Show ==
  /\ Idle
  /\ mounted = "yes" /\ ~visible
  /\ visible' = TRUE
  /\ queue' = Reveal
  /\ Budget(RevealStarts)
  /\ out' = <<Obs("show", 0, 0, "")>>
  /\ UNCHANGED <<mounted, key, strict, auto, refs, calls, eng, view>>

Unmount ==
  /\ Idle
  /\ mounted = "yes"
  /\ mounted' = "gone"
  /\ queue' = IF visible THEN <<"cleanup">> ELSE <<>>
  /\ out' = <<Obs("unmount", 0, 0, "")>>
  /\ UNCHANGED <<visible, key, strict, auto, refs, calls, eng, view>>

(* Effect setup: sync `state`, reset the view for a new engine, subscribe. *)
Setup ==
  /\ effEng' = slot
  /\ st' = [e |-> slot, s |-> estat[slot], h |-> erun[slot]]
  /\ IF viewEng # slot
     THEN /\ viewEng' = slot
          /\ ClearView
          /\ owner' = 0
     ELSE UNCHANGED <<viewEng, result, error, partial, samples, lat, owner>>
  /\ out' = <<Obs("subscribe", slot, 0, "")>>
  /\ UNCHANGED <<slot, engines, ekey, active, lastRun, starts, calls, eng>>

(* Effect cleanup: unsubscribe, release activeRunRef, and stop the run it
   owned with DISPOSED_REASON, without waiting for it to settle. *)
Cleanup ==
  LET h == active IN
  /\ effEng' = 0
  /\ active' = 0
  /\ IF h # 0 THEN StopEngine(heng[h]) ELSE UNCHANGED rab
  /\ out' = <<Obs("unsubscribe", effEng, 0, "")>>
            \o (IF h # 0 THEN <<Obs("stop", heng[h], 0, "disposed")>> ELSE <<>>)
  /\ UNCHANGED <<slot, engines, ekey, lastRun, viewEng, starts, calls,
                 estat, erun, rpc, rout, view>>

ReactOp ==
  /\ queue # <<>>
  /\ queue' = Tail(queue)
  /\ UNCHANGED <<mounted, visible, key, strict, auto>>
  /\ CASE Head(queue) = "setup" -> Setup
       [] Head(queue) = "cleanup" -> Cleanup
       [] OTHER -> StartCall

\* start() from an event handler of the visible, mounted component.
UserStart ==
  /\ Idle
  /\ mounted = "yes" /\ visible
  /\ StartCall
  /\ UNCHANGED host

-----------------------------------------------------------------------------
(* Quiet steps: they change nothing but `out`, so the model leaves them out of
   Next and only trace validation takes them (HookTrace's TraceNext). The
   properties read the state directly. *)

\* A render whose key the engine was created for: no new engine, no effect.
RenderSame(k) ==
  /\ Idle
  /\ mounted = "yes"
  /\ k = ekey[slot]
  /\ out' = <<Obs("render", 0, 0, k)>>
  /\ UNCHANGED <<host, refs, calls, eng, view>>

\* stop() with no active run.
IdleStop ==
  /\ Idle
  /\ mounted = "yes"
  /\ active = 0
  /\ out' = <<Obs("stop-call", 0, 0, "")>>
  /\ UNCHANGED <<host, refs, calls, eng, view>>

\* The rendered view, as the host reads it after a commit.
\* @type: (Str, Int) => $obs;
One(name, h) == [Obs("view", 0, 0, name) EXCEPT !.ps = IF h = 0 THEN {} ELSE {h}]
\* @type: (Str, Str, Set(Int)) => $obs;
ByPhase(name, ph, hs) == [Obs(name, 0, 0, ph) EXCEPT !.ps = hs]

Observe ==
  /\ Idle
  /\ mounted = "yes" /\ visible
  /\ out' = <<Obs("state", 0, st.h, st.s), One("result", result), One("error", error),
              One("partial", partial),
              ByPhase("samples", "download", samples["download"]),
              ByPhase("samples", "upload", samples["upload"]),
              ByPhase("latency", "download", lat["download"]),
              ByPhase("latency", "upload", lat["upload"])>>
  /\ UNCHANGED <<host, refs, calls, eng, view>>

Quiet == (\E k \in Keys : RenderSame(k)) \/ IdleStop \/ Observe

Next ==
  \/ \E k \in Keys : Mount(k) \/ Rerender(k)
  \/ Hide \/ Show \/ Unmount \/ ReactOp
  \/ UserStart \/ UserStop
  \/ \E h \in HookRuns :
       \/ Resume(h) \/ Finish(h) \/ Return(h) \/ RunSettles(h)
       \/ \E k \in Settled : EngSettle(h, k)
       \/ \E k \in EventChoices, ph \in EventPhases : EngEvent(h, k, ph)

(* React finishes a commit's effects, and promise continuations run. Every
   engine run eventually settles (formal/engine's assumption that adapter
   calls end) however often the host renders in between, which takes strong
   fairness: the host's commits disable EngSettle for a moment each time. The
   host is not assumed to do anything. *)
Fairness ==
  /\ WF_vars(ReactOp)
  /\ \A h \in HookRuns :
       /\ WF_vars(Resume(h)) /\ WF_vars(Finish(h)) /\ WF_vars(Return(h))
       /\ WF_vars(RunSettles(h))
       /\ SF_vars(\E k \in Settled : EngSettle(h, k))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties. *)

TypeOK ==
  /\ mounted \in {"never", "yes", "gone"} /\ visible \in BOOLEAN
  /\ key \in Keys \cup {""} /\ strict \in BOOLEAN /\ auto \in BOOLEAN
  /\ slot \in 0..MaxEngines /\ engines \in 0..MaxEngines
  /\ ekey \in [Engines -> Keys \cup {""}]
  /\ effEng \in 0..MaxEngines /\ viewEng \in 0..MaxEngines
  /\ active \in 0..MaxStarts /\ lastRun \in 0..MaxStarts /\ starts \in 0..MaxStarts
  /\ hpc \in [HookRuns -> {"idle", "waiting", "running", "returning", "returned"}]
  /\ heng \in [HookRuns -> 0..MaxEngines]
  /\ hval \in [HookRuns -> {"", "null", "threw"} \cup Settled]
  /\ busy \in [HookRuns -> BOOLEAN] /\ waitOn \in [HookRuns -> 0..MaxStarts]
  /\ stopReq \in [HookRuns -> BOOLEAN] /\ stopEarly \in [HookRuns -> BOOLEAN]
  /\ lis \in [HookRuns -> BOOLEAN] /\ onst \in [HookRuns -> 0..2]
  /\ estat \in [Engines -> Statuses] /\ erun \in [Engines -> 0..MaxStarts]
  /\ rpc \in [HookRuns -> {"none", "running", "settled", "resolved", "rejecting",
                           "rejected"}]
  /\ rab \in [HookRuns -> BOOLEAN] /\ rout \in [HookRuns -> {""} \cup Settled]
  /\ st \in [e : 0..MaxEngines, s : Statuses, h : 0..MaxStarts]
  /\ result \in 0..MaxStarts /\ error \in 0..MaxStarts /\ partial \in 0..MaxStarts
  /\ owner \in 0..MaxStarts
  /\ samples \in [Phases -> SUBSET HookRuns] /\ lat \in [Phases -> SUBSET HookRuns]

(* The hook has exactly one engine per (config signature, baseUrl,
   createEngine): the engine it uses was created for the latest render's
   key, and it creates a new one only when a render changes the key. *)
OneEnginePerKey ==
  /\ mounted # "never" => ekey[slot] = key
  /\ \A e \in Engines : e < engines => ekey[e] # ekey[e + 1]

(* The hook never calls engine.run() while that engine still runs, so
   start() never sees RunActiveError. *)
NoRunWhileEngineBusy ==
  \A h \in HookRuns : rpc[h] \notin {"rejecting", "rejected"} /\ hval[h] # "threw"

(* A start() made while another is active does nothing: it returns null,
   starts no engine run and calls no onStart. *)
BusyStartIsNoop ==
  \A h \in HookRuns :
    busy[h] => rpc[h] = "none" /\ onst[h] = 0 /\ hval[h] \in {"", "null"}

(* stop() is never lost: a stop() made before the run's engine run settled,
   including while it waited for an earlier run, aborts that engine run. *)
StopIsNeverLost ==
  \A h \in HookRuns :
    stopEarly[h] /\ rpc[h] \in {"running", "settled", "resolved"} => rab[h]

(* ADR 0005: an engine run goes on unstopped only while the start() call that
   made it owns the hook and the hook's effect is mounted on its engine.
   Unmount, a config change, StrictMode's simulated unmount and hiding an
   <Activity> all stop it. *)
NoOrphanRun ==
  \A h \in HookRuns :
    rpc[h] = "running" /\ ~rab[h] => active = h /\ effEng = heng[h]

(* The view (result, error, partial, samples, latencySamples) comes from one
   run only: the run that last reset it, on the view's engine. *)
ViewFromOwner ==
  /\ {result, error, partial} \subseteq {0, owner}
  /\ \A p \in Phases : samples[p] \subseteq {owner} /\ lat[p] \subseteq {owner}
  /\ owner # 0 => heng[owner] = viewEng

\* A mounted effect shows its own engine's view: a new engine starts fresh.
ViewFollowsEngine == effEng # 0 => viewEng = effEng

(* The start() call whose run-owned listener (an event of its engine run) or
   continuation (Finish, which outputs its listeners' removal) runs in a step;
   0 for none. *)
Writer ==
  IF out' = <<>> THEN 0
  ELSE IF \/ out'[1].k \in EventKinds \cup {"result", "error"} /\ lis[out'[1].h]
          \/ out'[1].k = "off"
       THEN out'[1].h ELSE 0

(* Action property: a superseded run (not activeRunRef.current) never writes
   result, error, partial, samples or latencySamples. *)
SupersededNeverWrites ==
  [][Writer # 0 /\ Writer # active =>
       UNCHANGED <<result, error, partial, samples, lat>>]_vars

(* Action property: a phase-reset of the current run drops that phase's
   samples and latency samples. *)
PhaseResetDropsPhase ==
  [][\A i \in DOMAIN out' :
       out'[i].k = "phase-reset" /\ active = out'[i].h /\ lis[out'[i].h] =>
         samples'[out'[i].p] = {} /\ lat'[out'[i].p] = {}]_vars

(* onStart is called at most once per start(), only by one that started an
   engine run, with that run's id (the "onstart" observation names it). *)
OnStartOnce ==
  \A h \in HookRuns :
    onst[h] <= 1 /\ (onst[h] = 1 => rpc[h] \in {"running", "settled", "resolved"})

\* While the effect is mounted, `state` mirrors its engine's state.
StateMirrorsEngine ==
  effEng # 0 => st = [e |-> effEng, s |-> estat[effEng], h |-> erun[effEng]]

Safety ==
  /\ OneEnginePerKey /\ NoRunWhileEngineBusy /\ BusyStartIsNoop /\ StopIsNeverLost
  /\ NoOrphanRun /\ ViewFromOwner /\ ViewFollowsEngine /\ OnStartOnce
  /\ StateMirrorsEngine

\* Liveness: every start() call returns.
EveryStartReturns == \A h \in HookRuns : hpc[h] # "idle" ~> hpc[h] = "returned"

-----------------------------------------------------------------------------
(* Inductive invariant, checked by Apalache for every state satisfying it,
   reachable or not: Init => IndInv, IndInv /\ Next => IndInv', and
   IndInv => Safety. No action reads `out`, so the step check starts from
   IndInvStart (out = <<>>): the successors of a state are the same whatever
   its `out` was. *)

\* Bounds for the Apalache checks.
ConstInit ==
  /\ MaxStarts = 3 /\ MaxEngines = 2 /\ Keys = {"a", "b"}
  /\ StrictChoices = BOOLEAN /\ AutoChoices = BOOLEAN
  /\ EventChoices = EventKinds /\ EventPhases = Phases

\* The effect operations a commit can still have queued: what is left of
\* Reveal, of a new engine's <<"cleanup">> \o Once, or of a lone cleanup.
QueueShape ==
  /\ queue \in {<<>>, <<"cleanup">>, Once, Tail(Once), <<"cleanup">> \o Once}
                \cup (IF strict THEN {Reveal, Tail(Reveal)} ELSE {})
  /\ Budget(IF queue = Reveal \/ (strict /\ queue = Tail(Reveal)) THEN RevealStarts
            ELSE IF queue \in {Once, Tail(Once), <<"cleanup">> \o Once} THEN OnceStarts
            ELSE 0)

\* How the effect, the host and the queued operations fit together.
HostShape ==
  /\ mounted = "never" =>
       /\ slot = 0 /\ engines = 0 /\ key = "" /\ queue = <<>> /\ visible
       /\ effEng = 0 /\ viewEng = 0 /\ starts = 0
  /\ mounted # "never" => slot = engines /\ engines >= 1 /\ key \in Keys
  /\ \A e \in Engines : (e <= engines) = (ekey[e] # "")
  /\ effEng <= engines /\ viewEng <= engines
  /\ queue = <<>> =>
       /\ (effEng # 0) = (mounted = "yes" /\ visible)
       /\ effEng # 0 => effEng = slot
  /\ queue # <<>> => mounted # "never"
  /\ queue # <<>> /\ Head(queue) = "setup" =>
       effEng = 0 /\ active = 0 /\ mounted = "yes" /\ visible
  /\ queue # <<>> /\ Head(queue) = "start" =>
       effEng = slot /\ effEng # 0 /\ mounted = "yes" /\ visible
  /\ queue # <<>> /\ Head(queue) = "cleanup" =>
       /\ effEng # 0
       /\ Len(queue) > 1 => mounted = "yes" /\ visible
       /\ mounted = "gone" => Len(queue) = 1
       /\ Len(queue) = 1 => ~visible \/ mounted = "gone"
  /\ queue # <<>> /\ Head(queue) # "cleanup" => mounted = "yes" /\ visible

\* How each start() call's record looks at each point of start().
CallShape(h) ==
  /\ (h > starts) = (hpc[h] = "idle")
  /\ hpc[h] \in {"idle", "returned"} =>
       /\ hval[h] = "" /\ ~busy[h] /\ waitOn[h] = 0 /\ ~stopReq[h]
       /\ ~stopEarly[h] /\ ~lis[h] /\ onst[h] = 0 /\ ~rab[h] /\ rout[h] = ""
       /\ rpc[h] \in {"none", "resolved", "rejected"}
  /\ hpc[h] = "idle" => heng[h] = 0 /\ rpc[h] = "none"
  /\ rpc[h] # "none" => heng[h] \in 1..engines /\ ~busy[h]
  /\ busy[h] =>
       /\ hpc[h] = "returning" /\ hval[h] = "null" /\ rpc[h] = "none"
       /\ heng[h] = 0 /\ ~stopReq[h] /\ ~lis[h]
  /\ hpc[h] = "waiting" =>
       /\ rpc[h] = "none" /\ ~lis[h] /\ hval[h] = "" /\ ~busy[h]
       /\ heng[h] \in 1..engines
       /\ waitOn[h] \in 1..starts /\ waitOn[h] < h
       /\ heng[waitOn[h]] = heng[h] /\ rpc[waitOn[h]] # "none"
       /\ active = h => lastRun = waitOn[h]
  /\ waitOn[h] # 0 => waitOn[h] < h
  /\ hpc[h] = "running" => lis[h] /\ rpc[h] # "none" /\ hval[h] = "" /\ ~busy[h]
  /\ lis[h] => hpc[h] = "running"
  /\ hpc[h] = "returning" => hval[h] # "" /\ rpc[h] \in {"none", "resolved", "rejected"}
  /\ onst[h] = (IF hpc[h] # "returned" /\ rpc[h] \in {"running", "settled", "resolved"}
                 THEN 1 ELSE 0)
  /\ stopReq[h] => hpc[h] \in {"waiting", "running", "returning"} /\ ~busy[h]
  /\ stopEarly[h] => stopReq[h]
  /\ stopReq[h] /\ rpc[h] = "running" => rab[h]
  /\ rab[h] => rpc[h] \in {"running", "settled", "resolved"}
  /\ rpc[h] \in {"settled", "resolved"} /\ hpc[h] # "returned" => rout[h] \in Settled
  /\ rpc[h] \in {"none", "running"} => rout[h] = ""
  /\ rab[h] /\ rout[h] # "" => rout[h] = "aborted"
  /\ rpc[h] = "running" => estat[heng[h]] = "running" /\ erun[heng[h]] = h
  \* The engine's state names the latest run started on it.
  /\ rpc[h] \in {"running", "settled", "resolved"} => erun[heng[h]] >= h
  /\ rpc[h] = "settled" => queue = <<>> /\ erun[heng[h]] = h
  /\ rpc[h] \in {"settled", "resolved"} /\ erun[heng[h]] = h /\ rout[h] # "" =>
       estat[heng[h]] = rout[h]

\* The engines: one run at a time, owned by the call that made it.
EngineShape ==
  \A e \in Engines :
    /\ e > engines => estat[e] = "idle" /\ erun[e] = 0
    /\ (erun[e] = 0) = (estat[e] = "idle")
    /\ erun[e] # 0 =>
         /\ erun[e] <= starts /\ heng[erun[e]] = e
         /\ rpc[erun[e]] \in {"running", "settled", "resolved"}
    /\ estat[e] = "running" => rpc[erun[e]] = "running"
    /\ estat[e] \in Settled => rpc[erun[e]] \in {"settled", "resolved"}
    \* The hook's own engine is busy only with the run start() last made.
    /\ e = slot /\ estat[e] = "running" => lastRun = erun[e]

\* activeRunRef, lastEngineRunRef and the view.
RefShape ==
  /\ active # 0 =>
       /\ active <= starts /\ hpc[active] \in {"waiting", "running"}
       /\ ~busy[active] /\ effEng # 0 /\ heng[active] = effEng /\ owner = active
  /\ lastRun # 0 =>
       /\ lastRun <= starts /\ rpc[lastRun] # "none" /\ heng[lastRun] \in 1..engines
  \* lastEngineRunRef is the latest run start() made.
  /\ \A h \in HookRuns : rpc[h] # "none" => lastRun >= h
  /\ owner # 0 => owner <= starts /\ ~busy[owner] /\ heng[owner] \in 1..engines
  /\ partial # 0 => partial = error
  /\ result # 0 => rpc[result] \in {"settled", "resolved"} /\ rout[result] \in {"", "complete"}
  /\ error # 0 => rpc[error] \in {"settled", "resolved"} /\ rout[error] # "complete"
  /\ \A p \in Phases : \A h \in samples[p] \cup lat[p] : rpc[h] # "none"
  /\ result # 0 => error = 0
  /\ st.e <= engines /\ (st.e = 0 => st = [e |-> 0, s |-> "idle", h |-> 0])
  /\ st.e # 0 => st.h = 0 \/ heng[st.h] = st.e

CallShapes == \A h \in HookRuns : CallShape(h)

StateInv ==
  /\ TypeOK
  /\ QueueShape
  /\ strict \in StrictChoices /\ auto \in AutoChoices
  /\ HostShape /\ EngineShape /\ RefShape /\ CallShapes

IndInv == StateInv /\ Safety

IndInvStart == StateInv /\ out = <<>> /\ Safety

-----------------------------------------------------------------------------
(* Reachability witnesses: each must be VIOLATED (the situation occurs). *)

\* StrictMode's simulated unmount disposed a run; the next start() waits for it.
W_WaitForDisposedRun ==
  ~\E h \in HookRuns : hpc[h] = "waiting" /\ rpc[waitOn[h]] = "running"
\* stop() while the run waits for the engine.
W_StopWhileWaiting == ~\E h \in HookRuns : hpc[h] = "waiting" /\ stopReq[h]
\* A waiting start() superseded before the engine was free returns null.
W_SupersededWhileWaiting ==
  ~\E h \in HookRuns : hpc[h] = "returning" /\ hval[h] = "null" /\ ~busy[h] /\ rpc[h] = "none"
\* A start() during an active run.
W_BusyStart == ~\E h \in HookRuns : busy[h]
\* A disposed run still running while the hook runs another engine.
W_DisposedRunOutlivesEngine ==
  ~\E h1, h2 \in HookRuns :
     rpc[h1] = "running" /\ rab[h1] /\ rpc[h2] = "running" /\ heng[h1] # heng[h2]
\* An effect re-run on the same engine keeps the finished run's result.
W_ResultKeptOnReveal ==
  ~(result # 0 /\ Len(out) = 1 /\ out[1].k = "subscribe" /\ hpc[result] = "returned")
\* An effect setup syncs `state` to a run that ended while unsubscribed.
W_StateSyncedOnReveal ==
  ~(Len(out) = 1 /\ out[1].k = "subscribe" /\ st.s = "aborted" /\ hpc[st.h] = "returned")
\* A phase-reset of the current run.
W_PhaseReset ==
  ~(Len(out) = 1 /\ out[1].k = "phase-reset" /\ out[1].h = active /\ active # 0)
=============================================================================
