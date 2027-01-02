/*
 * Spektra Groups: device glue for group-ui.js and pump-ui.js (Max only).
 * Provides groupSource() from the shared store (Dict "spektra_groups" + each
 * member's buffer~), cached for 250 ms so drawing at 30 fps stays cheap.
 *
 * In: group <0-4 Off/A-D> | key <0-12, 0 = off> | selfid <member id> | trackname (look up this track's name)
 */
var glue = { group: 0, key: -1, self: null, selfName: null, cache: null, at: 0, tag: "Spektra Groups", logT: 0, logQ: [] };
// Console (Max window): one line when this view's member set changes, with the reason, at most one
// line per LOG_MS (extra events are counted into the next line). Silent while nothing changes.
var LOG_MS = 3000, LOG_TEXT = { join: "joined", back: "back in the registry", missing: "registry entry missing, holding its last data",
    left: "left the group", moved: "moved to group", expired: "dropped: no heartbeat for 10 s" };
function glueLog(now, line) {
    if (line) glue.logQ.push(line);
    if (!glue.logQ.length || now - glue.logT < LOG_MS) return;
    var first = glue.logQ[0], more = glue.logQ.length - 1;
    glue.logQ = []; glue.logT = now;
    try { post(glue.tag + (glue.selfName ? " (" + glue.selfName + ")" : "") + ": " + first + (more > 0 ? " (+" + more + " more)" : "") + "\n"); } catch (e) { }
}
function logEvents(now) {
    if (!glue.versionPosted) {                                     // which build Live actually loaded
        glue.versionPosted = true;
        try { if (typeof SPEKTRA_VERSION !== "undefined") post(glue.tag + " " + SPEKTRA_VERSION + " loaded\n"); } catch (e) { }
    }
    SpektraStore.drainEvents().forEach(function (e) {
        if (e.kind === "join" && !glue.loggedOnce) return;          // the initial roster is not news
        glueLog(now, "Group " + e.group + " \u00b7 " + e.name + " " + LOG_TEXT[e.kind] + (e.kind === "moved" ? " " + (e.extra || "\u2013") : (e.extra && e.kind !== "expired" ? " (" + e.extra + ")" : "")));
    });
    glue.loggedOnce = true;
    glueLog(now, null);
}
function group(i) { var g = Math.max(0, Math.min(4, Math.round(+i || 0))); if (g !== glue.group) glue.loggedOnce = false; glue.group = g; glue.cache = null; }
function key(i) { glue.key = Math.round(+i || 0) - 1; glue.cache = null; }
function selfid(id) { glue.self = String(id); glue.cache = null; }
function trackname() {
    try {
        var api = new LiveAPI(function () { }, "this_device canonical_parent"), n = api.get("name");
        glue.selfName = String(n && n.join ? n.join(" ") : n).replace(/^"|"$/g, "");
    } catch (e) { }
}
function groupSource() {
    if (!glue.group) return { members: [], roster: [], group: "Off", selfName: glue.selfName };
    var now = Date.now();
    if (!glue.cache || now - glue.at > 250) {
        var g = SpektraStore.GROUPS[glue.group], ms = SpektraStore.readMembers(g), selfId = glue.self;
        if (!selfId && glue.selfName) ms.forEach(function (m) { if (m.name === glue.selfName) selfId = m.id; });
        // roster: every device announcing this group, analysable or not (state live/stopped/silent, beats)
        // sig changes only when a member joins/leaves, publishes a new beat or reports another latency: views re-analyse on that
        var sig = g + "|" + ms.map(function (m) { return m.id + ":" + m.pub.beats + (m.latency ? ":" + m.latency.beforeMs.toFixed(2) : ""); }).join(",");
        glue.cache = { members: ms, roster: SpektraStore.list(g), group: g, key: glue.key, self: selfId, selfName: glue.selfName, sig: sig, sel: SpektraStore.getSel(g),
                       setSel: function (s) { SpektraStore.setSel(g, s); glue.cache = null; } };
        glue.at = now;
        logEvents(now);
    }
    return glue.cache;
}
