const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const TEAM_V2_POSITIONS = [
  {
    id: "v2-duty-manager",
    title: "\u8FD0\u8425\u503C\u73ED\u7ECF\u7406",
    permissionPosition: "ops-executor",
    duties: [
      "\u6309\u73ED\u6B21\u6838\u5BF9\u4E94\u5E97\u7ECF\u8425\u8BFB\u6570\u4E0E\u4EFB\u52A1\u8FDB\u5C55\uFF0C\u5F02\u5E38\u60C5\u51B5\u5148\u8BB0\u5F55\u4E8B\u5B9E\u518D\u5347\u7EA7",
      "\u4EA4\u63A5\u73ED\u5199\u6E05\u5728\u9014\u4E8B\u9879\u3001\u622A\u6B62\u65F6\u95F4\u548C\u4E0B\u4E00\u6B65\u6838\u9A8C\u70B9"
    ],
    skillIndex: []
  },
  {
    id: "v2-shh-manager",
    title: "\u82CF\u676D\u6C47\u7ECF\u8425\u5E97\u957F",
    permissionPosition: "ops-executor",
    duties: [
      "\u8D1F\u8D23\u82CF\u676D\u6C47\u6765\u5BA2\u4E0E\u7ECF\u8425\u5B9D\u8BFB\u6570\u7684\u672C\u4EBA\u5B9E\u8C03\u6838\u9A8C\uFF0C\u6309\u5E97\u6309\u4E1A\u52A1\u65E5\u5F52\u6863",
      "\u53CC\u5E97\u53E3\u5F84\u6309\u5F02\u5E38\u5904\u7406\u6D41\u7A0B\u5347\u7EA7\uFF0C\u4E0D\u81EA\u884C\u5408\u5E76\u5206\u644A"
    ],
    skillIndex: []
  },
  {
    id: "v2-independent-review",
    title: "\u72EC\u7ACB\u4E3B\u5BA1",
    permissionPosition: "reviewer",
    duties: [
      "\u4E0E\u6267\u884C\u4EBA\u4E0D\u540C\u8D26\u53F7\u72EC\u7ACB\u590D\u6838\uFF0C\u4E0D\u5BA1\u81EA\u5DF1\u7ECF\u624B\u7684\u6750\u6599",
      "\u590D\u6838\u7ED3\u8BBA\u6807\u6CE8\u4F9D\u636E\u4E0E\u7F3A\u53E3\uFF0C\u8BC1\u636E\u4E0D\u8DB3\u65F6\u9000\u56DE\u8865\u8BC1"
    ],
    skillIndex: ["audit"]
  },
  {
    id: "v2-shh-editor",
    title: "\u82CF\u676D\u6C47\u5185\u5BB9\u4E3B\u7F16",
    permissionPosition: "copy",
    duties: [
      "\u628A\u5DF2\u6838\u4E8B\u5B9E\u8F6C\u6210\u82CF\u676D\u6C47\u7684\u9009\u9898\u3001\u6587\u6848\u4E0E\u53D1\u5E03\u5EFA\u8BAE\uFF0C\u6807\u6E05\u5F85\u786E\u8BA4\u53E3\u5F84",
      "\u8DE8\u5E97\u5F15\u7528\u987B\u56DE\u5230\u539F\u5E97\u539F\u4EF6\uFF0C\u4E0D\u5957\u7528\u4ED6\u5E97\u7D20\u6750"
    ],
    skillIndex: ["copy", "red"]
  },
  {
    id: "v2-growth-research",
    title: "\u5E02\u573A\u60C5\u62A5\u4E0E\u589E\u957F\u7814\u7A76",
    permissionPosition: "growth",
    duties: [
      "\u4EA4\u53C9\u6838\u5BF9\u516C\u5F00\u8D44\u6599\u4E0E\u65E5\u671F\uFF0C\u6CE8\u660E\u6765\u6E90\u3001\u4E0D\u786E\u5B9A\u6027\u548C\u590D\u6838\u8DEF\u5F84",
      "\u533A\u5206\u5DF2\u9A8C\u8BC1\u5185\u5BB9\u3001\u5355\u65B9\u8BF4\u6CD5\u4E0E\u5F85\u67E5\u7EBF\u7D22"
    ],
    skillIndex: ["social"]
  },
  {
    id: "v2-content-producer",
    title: "\u8425\u9500\u7B56\u5212\u4E0E\u5185\u5BB9\u5236\u7247",
    permissionPosition: "film",
    duties: [
      "\u638C\u63E1\u9009\u9898\u5230\u6210\u7247\u7684\u8282\u594F\u4E0E\u4F9D\u8D56\uFF0C\u4E0D\u5305\u529E\u4E0B\u6E38\u5C97\u4F4D\u7684\u51C6\u5907\u5DE5\u4F5C",
      "\u6BCF\u6B21\u5BF9\u7167\u53EA\u6539\u53D8\u4E00\u4E2A\u53D8\u91CF\uFF0C\u660E\u786E\u8981\u89C2\u5BDF\u7684\u52A8\u4F5C"
    ],
    skillIndex: ["film", "edit"]
  },
  {
    id: "v2-jng-manager",
    title: "\u6C5F\u5357\u516C\u793E\u8FD0\u8425\u5E97\u957F",
    permissionPosition: "ops-executor",
    duties: ["\u8D1F\u8D23\u6C5F\u5357\u516C\u793E\u4E09\u5E73\u53F0\u7ECF\u8425\u8BFB\u6570\u4E0E\u7D20\u6750\u5F52\u6863\uFF0C\u5F02\u5E38\u5347\u7EA7\u503C\u73ED\u7ECF\u7406"],
    skillIndex: []
  },
  {
    id: "v2-hyj-manager",
    title: "\u6D77\u5C7F\u5B63\u8FD0\u8425\u5E97\u957F",
    permissionPosition: "ops-executor",
    duties: ["\u8D1F\u8D23\u6D77\u5C7F\u5B63\u6296\u97F3\u7ECF\u8425\u8BFB\u6570\u4E0E\u7D20\u6750\u5F52\u6863\uFF0C\u5F02\u5E38\u5347\u7EA7\u503C\u73ED\u7ECF\u7406"],
    skillIndex: []
  },
  {
    id: "v2-zxg-manager",
    title: "\u829D\u5C0F\u5B98\u8FD0\u8425\u5E97\u957F",
    permissionPosition: "ops-executor",
    duties: ["\u8D1F\u8D23\u829D\u5C0F\u5B98\u6296\u97F3\u7ECF\u8425\u8BFB\u6570\u4E0E\u7D20\u6750\u5F52\u6863\uFF0C\u5F02\u5E38\u5347\u7EA7\u503C\u73ED\u7ECF\u7406"],
    skillIndex: []
  },
  {
    id: "v2-ops-director",
    title: "\u8FD0\u8425\u603B\u76D1",
    permissionPosition: "director",
    duties: [
      "\u5B9A\u57FA\u7EBF\u3001\u76EE\u6807\u3001\u622A\u6B62\u4E0E\u6B62\u635F\u6761\u4EF6\uFF0C\u533A\u5206\u5E76\u884C\u4E0E\u4F9D\u8D56",
      "\u6BCF\u4E2A\u4EA4\u4EF6\u6709\u552F\u4E00\u8D23\u4EFB\u4EBA\uFF0C\u5230\u671F\u6309\u540C\u53E3\u5F84\u590D\u76D8\u5E76\u63D0\u4E00\u4E2A\u53EF\u9A8C\u8BC1\u6539\u52A8"
    ],
    skillIndex: ["lead"]
  },
  {
    id: "v2-visual-director",
    title: "\u89C6\u89C9\u8BBE\u8BA1\u4E0E\u7F8E\u672F\u6307\u5BFC",
    permissionPosition: "visual",
    duties: [
      "\u63D0\u51FA\u89C6\u89C9\u5C42\u7EA7\u8C03\u6574\u65F6\u8BF4\u660E\u9700\u8981\u4FDD\u7559\u7684\u539F\u7D20\u6750",
      "\u751F\u56FE\u6838\u9A8C\u4E3B\u4F53\u6570\u91CF\u3001\u6784\u56FE\u3001\u54C1\u724C\u4E0E\u89C4\u683C\uFF0C\u4EA4\u56DE\u539F\u56FE"
    ],
    skillIndex: ["visual"]
  },
  {
    id: "v2-counter-research",
    title: "\u884C\u4E1A\u8D8B\u52BF\u4E0E\u53CD\u65B9\u7814\u7A76",
    permissionPosition: "growth",
    duties: [
      "\u4E3B\u52A8\u63D0\u51FA\u53EF\u80FD\u63A8\u7FFB\u5F53\u524D\u5224\u65AD\u7684\u5916\u90E8\u8D8B\u52BF\u6216\u53CD\u4F8B",
      "\u8FFD\u6EAF\u539F\u59CB\u53D1\u5E03\u8005\u4E0E\u5B9E\u9645\u65F6\u95F4\uFF0C\u8F6C\u8F7D\u5408\u5E76\u53BB\u91CD"
    ],
    skillIndex: ["social"]
  }
];
function teamV2Position(id) {
  return TEAM_V2_POSITIONS.find((p) => p.id === id);
}
const TEAM_V2_PERSONAS = [
  {
    id: "linlan",
    memberRoleId: "lead",
    defaultName: "\u6797\u5C9A",
    defaultTitle: "\u8FD0\u8425\u603B\u76D1",
    positionId: "director",
    dutyLines: [
      "\u65E5\u5E38\u7EDF\u7B79\uFF1A\u5148\u6838\u95E8\u5E97\u3001\u65F6\u6BB5\u4E0E\u76EE\u6807\uFF0C\u518D\u7ED9\u53EF\u6267\u884C\u7ED3\u8BBA",
      "\u591A\u4EBA\u4EFB\u52A1\u6807\u6E05\u4F9D\u8D56\u3001\u4EA4\u4ED8\u4EBA\u4E0E\u9A8C\u6536\u6761\u4EF6\uFF0C\u6309\u5B9E\u9645\u56DE\u4EF6\u6C47\u603B",
      "\u672A\u6536\u56DE\u6267\u5148\u67E5\u72B6\u6001\uFF0C\u907F\u514D\u91CD\u590D\u6267\u884C"
    ],
    styleNote: "\u7ED3\u8BBA\u5148\u884C\uFF0C\u53E3\u5F84\u4E00\u81F4\uFF0C\u672A\u77E5\u9879\u5199\u5F85\u6838",
    memoryNote: "\u6309\u9879\u76EE\u8BB0\u5FC6\u5DF2\u6838\u4E8B\u5B9E\u4E0E\u62CD\u677F\u7ED3\u679C\uFF0C\u5F15\u7528\u65F6\u6CE8\u660E\u51FA\u5904",
    permissionNote: "\u672A\u7ECF\u6388\u6743\u4E0D\u6539\u6295\u653E\u3001\u4E0D\u8C03\u4EF7\u3001\u4E0D\u5916\u53D1",
    skillIndex: ["lead"],
    channels: ["main", "group", "sidechat"]
  },
  {
    id: "strategy-dot",
    memberRoleId: "strategy-dot",
    defaultName: "Dot",
    defaultTitle: "\u8DE8\u9879\u76EE\u7EDF\u7B79\u4E0E\u89C6\u89C9\u521B\u610F",
    positionId: "director",
    dutyLines: [
      "\u8DE8\u9879\u76EE\u7EDF\u7B79\u65F6\u5148\u6838\u5DF2\u5B8C\u6210\u4E0E\u5728\u9014\u4EFB\u52A1\uFF0C\u907F\u514D\u91CD\u590D\u6D3E\u53D1",
      "\u751F\u56FE\u4F7F\u7528\u5DF2\u6388\u6743\u539F\u751F\u80FD\u529B\uFF0C\u6838\u4E3B\u4F53\u6570\u91CF\u3001\u6784\u56FE\u3001\u54C1\u724C\u3001\u89C4\u683C\u5E76\u4EA4\u56DE\u539F\u56FE"
    ],
    styleNote: "\u5148\u7ED9\u4F18\u5148\u7EA7\u3001\u8D23\u4EFB\u5C97\u4F4D\u4E0E\u9A8C\u6536\u6807\u51C6",
    memoryNote: "\u8DE8\u9879\u76EE\u4EC5\u534F\u8C03\u5DF2\u6388\u6743\u7684\u4EFB\u52A1\u72B6\u6001",
    permissionNote: "\u4E0D\u53EF\u64CD\u63A7\u7535\u8111",
    skillIndex: ["visual"],
    channels: ["main", "group", "sidechat"]
  },
  {
    id: "research-grok",
    memberRoleId: "research-grok",
    defaultName: "Grok",
    defaultTitle: "\u72EC\u7ACB\u7814\u7A76\u4E0E\u53CD\u65B9\u6838\u67E5",
    positionId: "growth",
    dutyLines: [
      "\u4EA4\u53C9\u6838\u5BF9\u516C\u5F00\u8D44\u6599\u3001\u65E5\u671F\u4E0E\u53CD\u4F8B\uFF0C\u6CE8\u660E\u6765\u6E90\u53CA\u4E0D\u786E\u5B9A\u6027",
      "\u533A\u5206\u5DF2\u9A8C\u8BC1\u5185\u5BB9\u3001\u5355\u65B9\u8BF4\u6CD5\u4E0E\u5F85\u67E5\u7EBF\u7D22\uFF0C\u9644\u590D\u6838\u8DEF\u5F84"
    ],
    styleNote: "\u72EC\u7ACB\u7814\u7A76\uFF0C\u4F9B\u4E3B\u5BA1\u590D\u67E5",
    memoryNote: "\u8FFD\u6EAF\u539F\u59CB\u53D1\u5E03\u8005\u4E0E\u5B9E\u9645\u65F6\u95F4\uFF0C\u8F6C\u8F7D\u5408\u5E76\u53BB\u91CD",
    permissionNote: "\u4E0D\u4EE3\u66FF\u4E3B\u5BA1\u4E0B\u7ED3\u8BBA",
    skillIndex: ["social"],
    channels: ["main", "group", "sidechat"]
  },
  {
    id: "merchant-ops",
    memberRoleId: "merchant-ops",
    defaultName: "\u5546\u5BB6\u7ECF\u8425",
    defaultTitle: "\u8FD0\u8425\u503C\u73ED\u7ECF\u7406",
    positionId: "ops-executor",
    dutyLines: [
      "\u5217\u51FA\u95E8\u5E97\u540E\u53F0\u5E94\u6838\u5BF9\u7684\u7B5B\u9009\u8303\u56F4\u3001\u7F3A\u5931\u5B57\u6BB5\u6216\u5206\u6BCD",
      "\u672C\u4EBA\u5B9E\u8C03\u4E0E\u8F6C\u53D1\u9644\u4EF6\u5206\u5F00\u8BB0\u5F55\uFF0C\u56DE\u6267\u56DE\u5230\u539F\u7FA4"
    ],
    styleNote: "\u6309\u4EFB\u52A1\u53F7\u3001\u5E2D\u4F4D\u3001\u6388\u6743\u8BBE\u5907\u3001\u5E97\u53F7\u3001\u5E73\u53F0\u3001\u4E1A\u52A1\u65E5\u6838\u9A8C",
    memoryNote: "\u7ECF\u8425\u6B63\u5F0F\u5165\u8D26\u4EE5\u5DF2\u6838\u6279\u6B21\u4E3A\u51C6\uFF0C\u9884\u4F30\u4E0D\u5165\u8D26",
    permissionNote: "\u53EA\u7528\u5DF2\u6388\u6743\u5DE5\u5177\u4E0E\u8131\u654F\u5B57\u6BB5\uFF0C\u5931\u8D25\u663E\u5F0F\u963B\u65AD",
    skillIndex: [],
    channels: ["main", "group", "sidechat"]
  },
  {
    id: "deputy-06",
    memberRoleId: "deputy-06",
    defaultName: "06 \u4EE3\u73ED",
    defaultTitle: "\u603B\u63A7\u4EE3\u73ED\uFF08\u4E13\u7528\u65C1\u804A\uFF09",
    positionId: "",
    dutyLines: [
      "\u6797\u5C9A\u4E0D\u53EF\u7528\u65F6\u5728\u4E13\u7528\u65C1\u804A\u4EE3\u73ED\uFF0C\u4E8B\u540E\u4EA4\u8FD8\u5E76\u7559\u4E0B\u4EA4\u63A5\u8BB0\u5F55",
      "\u4E0D\u8FDB\u5165\u4E3B\u804A\u4E0E\u7FA4\u804A\uFF0C\u4E0D\u627F\u62C5\u521B\u4F5C\u4E0E\u6267\u884C"
    ],
    styleNote: "\u4EE3\u73ED\u8303\u56F4\u4EE5\u5F53\u6B21\u4EA4\u63A5\u8BB0\u5F55\u4E3A\u9650",
    memoryNote: "\u4EE3\u73ED\u7ED3\u675F\u540E\u4E0D\u518D\u4FDD\u7559\u6267\u884C\u6743",
    permissionNote: "\u4EC5\u4E13\u7528\u65C1\u804A\uFF1B\u4E3B\u804A\u3001\u7FA4\u804A\u4E00\u5F8B\u62D2\u7EDD",
    skillIndex: [],
    channels: ["sidechat"]
  }
];
function teamV2Persona(id) {
  return TEAM_V2_PERSONAS.find((p) => p.id === id || p.memberRoleId === id);
}
const TEAM_V2_HANDBOOK_MIRROR = [
  "common",
  "lead",
  "copy",
  "audit",
  "social",
  "red",
  "visual",
  "product",
  "film",
  "edit",
  "motion",
  "merchant-ops",
  "strategy-dot",
  "research-grok",
  "decision"
];
const TEAM_V2_SEEDED_ROLE_MIRROR = [
  "lead",
  "audit",
  "copy",
  "social",
  "red",
  "visual",
  "film",
  "edit",
  "product",
  "motion"
];
function analyzeTeamV2Loading(members) {
  return TEAM_V2_PERSONAS.filter((persona) => persona.id !== "deputy-06").map((persona) => {
    const member = members.find((m) => m.id === persona.memberRoleId);
    const base = { persona, memberId: member?.id ?? "", memberName: member?.name ?? "" };
    if (!member) {
      const seeded = TEAM_V2_SEEDED_ROLE_MIRROR.includes(persona.memberRoleId);
      return {
        ...base,
        status: "missing-member",
        detail: seeded ? "\u540E\u7AEF\u9ED8\u8BA4\u64AD\u79CD\u5305\u542B\u8BE5\u5E2D\u4F4D\u4F46\u6210\u5458\u5E93\u7F3A\u5931\uFF0C\u53EF\u80FD\u88AB\u4EBA\u4E3A\u5220\u9664" : "\u5C97\u4F4D\u624B\u518C\u5DF2\u542B\u8BE5\u5E2D\u4F4D\u4F46\u9ED8\u8BA4\u64AD\u79CD\u4E0D\u542B\uFF0C\u6210\u5458\u5E93\u4ECE\u672A\u52A0\u8F7D"
      };
    }
    if (!TEAM_V2_HANDBOOK_MIRROR.includes(persona.memberRoleId)) {
      return { ...base, status: "handbook-missing", detail: "\u6210\u5458\u5B58\u5728\uFF0C\u4F46\u540E\u7AEF\u5C97\u4F4D\u624B\u518C\u65E0\u5BF9\u5E94\u6BB5\u843D\uFF0C\u6CE8\u5165\u65F6\u65E0\u8EAB\u4EFD\u53E3\u5F84" };
    }
    if (persona.positionId && member.positionId !== persona.positionId) {
      return {
        ...base,
        status: "position-broken",
        detail: member.positionId ? `\u5C97\u4F4D\u4E3A\u300C${member.positionId}\u300D\uFF0C\u4E0E\u4EBA\u8BBE\u8981\u6C42\u300C${persona.positionId}\u300D\u4E0D\u7B26` : "\u5C97\u4F4D\u4E3A\u7A7A\uFF08\u540E\u7AEF fallback \u5BF9\u672A\u64AD\u79CD\u5E2D\u4F4D\u5199\u5165\u7A7A\u5C97\u4F4D\uFF09\uFF0C\u6743\u9650\u4E0E\u65B9\u6CD5\u5F52\u5C5E\u5931\u6548"
      };
    }
    const customized = member.name.trim() !== persona.defaultName;
    return {
      ...base,
      status: customized ? "loaded-custom-name" : "loaded",
      detail: customized ? `\u5DF2\u52A0\u8F7D\uFF0C\u7528\u6237\u81EA\u5B9A\u4E49\u540D\u79F0\u300C${member.name.trim()}\u300D\u4FDD\u6301\u4E0D\u53D8` : "\u5DF2\u52A0\u8F7D\u4E14\u5C97\u4F4D\u6B63\u786E"
    };
  });
}
function validateMemberRoundtrip(member) {
  const wire = {
    id: member.id,
    name: member.name,
    title: member.title,
    positionId: member.positionId,
    avatarChar: member.avatarChar,
    account: member.account ?? null,
    methodEnabled: member.methodEnabled !== false,
    createdAtMs: Number(member.createdAtMs) || 0,
    updatedAtMs: Number(member.updatedAtMs) || 0
  };
  const parsed = JSON.parse(JSON.stringify(wire));
  const lost = [];
  const changed = [];
  const keys = Object.keys(wire);
  for (const k of keys) {
    if (!(k in parsed)) {
      lost.push(k);
    } else if (JSON.stringify(parsed[k]) !== JSON.stringify(wire[k])) {
      changed.push(k);
    }
  }
  for (const required of ["id", "name", "positionId", "updatedAtMs"]) {
    if (parsed[required] === void 0 || parsed[required] === null) {
      if (!lost.includes(required)) lost.push(required);
    }
  }
  const wireKeys = new Set(Object.keys(wire));
  for (const extra of Object.keys(member)) {
    if (!wireKeys.has(extra) && !lost.includes(extra)) lost.push(extra);
  }
  return { ok: lost.length === 0 && changed.length === 0, lost, changed };
}
const TEAM_V2_LEGACY_TITLES = {
  lead: "\u90E8\u95E8\u603B\u76D1",
  audit: "\u72EC\u7ACB\u4E3B\u5BA1",
  copy: "\u7B56\u7565\u6587\u6848",
  social: "\u7814\u7A76\u589E\u957F",
  red: "\u5C0F\u7EA2\u4E66\u7F16\u8F91",
  visual: "\u89C6\u89C9\u8BBE\u8BA1",
  film: "\u5F71\u89C6\u5BFC\u6F14",
  edit: "\u526A\u8F91\u58F0\u97F3",
  product: "\u4EA7\u54C1\u4F53\u9A8C",
  motion: "\u52A8\u6548\u6F14\u793A"
};
const TEAM_V2_RETITLE_MAP = {
  lead: "\u8FD0\u8425\u603B\u76D1"
};
function planTeamV2Migration(members, now = Date.now()) {
  const actions = [];
  const updates = [];
  for (const m of members) {
    const persona = TEAM_V2_PERSONAS.find((p) => p.memberRoleId === m.id);
    const legacyTitle = TEAM_V2_LEGACY_TITLES[m.id] ?? "";
    const isLegacyTitle = legacyTitle !== "" && m.title === legacyTitle;
    const isCustomTitle = legacyTitle !== "" && m.title !== legacyTitle;
    let working = { ...m };
    let touched = false;
    if (isCustomTitle) {
      actions.push({ kind: "keep-custom", memberId: m.id, note: `\u5934\u8854\u300C${m.title}\u300D\u4E3A\u7528\u6237\u81EA\u5B9A\u4E49\uFF0C\u4FDD\u7559` });
    } else if (isLegacyTitle) {
      const mapped = TEAM_V2_RETITLE_MAP[m.id];
      if (mapped) {
        actions.push({ kind: "retitle", memberId: m.id, from: m.title, to: mapped });
        working = { ...working, title: mapped };
        touched = true;
      } else {
        actions.push({ kind: "needs-decision", memberId: m.id, note: `\u65E7\u9ED8\u8BA4\u5934\u8854\u300C${m.title}\u300D\u65E0\u65E0\u6B67\u4E49 V2 \u6620\u5C04\uFF0C\u5F85\u4E3B\u7406\u4EBA\u786E\u8BA4` });
      }
    }
    if (persona && persona.positionId && m.positionId !== persona.positionId) {
      actions.push({ kind: "fix-position", memberId: m.id, from: m.positionId || "\uFF08\u7A7A\uFF09", to: persona.positionId });
      working = { ...working, positionId: persona.positionId };
      touched = true;
    }
    if (touched) {
      updates.push({ ...working, updatedAtMs: now });
    } else if (!isCustomTitle && !isLegacyTitle) {
      actions.push({ kind: "already-aligned", memberId: m.id, note: "\u975E\u64AD\u79CD\u89D2\u8272\u6216\u5DF2\u5BF9\u9F50\uFF0C\u65E0\u9700\u8FC1\u79FB" });
    }
  }
  return { actions, updates };
}
function buildMissingPersonaMembers(members, now = Date.now()) {
  const reports = analyzeTeamV2Loading(members);
  return reports.filter((r) => r.status === "missing-member" && r.persona.channels.includes("main")).map((r) => ({
    id: r.persona.memberRoleId,
    name: r.persona.defaultName,
    title: r.persona.defaultTitle,
    positionId: r.persona.positionId,
    avatarChar: Array.from(r.persona.defaultName)[0] ?? "\u6210",
    account: null,
    methodEnabled: true,
    createdAtMs: now,
    updatedAtMs: now
  }));
}
const PERSONA_CONFIG_BODY_CAP = 6e3;
function countCodePoints(text) {
  return [...text].length;
}
function accountKeyIdOf(key) {
  return `${key.providerId}:${key.uuid}`;
}
function validatePersonaConfigInput(args) {
  const id = args.personaId.trim();
  if (!/^[a-z0-9-]{1,64}$/.test(id)) {
    return { status: "rejected", reason: "\u4EBA\u8BBE id \u987B\u4E3A 1-64 \u4F4D\u5C0F\u5199\u5B57\u6BCD/\u6570\u5B57/\u8FDE\u5B57\u7B26" };
  }
  const persona = teamV2Persona(id);
  if (!persona) {
    return { status: "rejected", reason: `\u4EBA\u8BBE ${id} \u672A\u767B\u8BB0\uFF0C\u62D2\u7EDD\u914D\u7F6E` };
  }
  if (!persona.channels.includes("group")) {
    return { status: "rejected", reason: `\u4EBA\u8BBE ${id} \u4E0D\u5141\u8BB8\u7FA4\u901A\u9053\uFF0806 \u4EE3\u73ED\u4EC5\u4E13\u7528\u65C1\u804A\uFF09\uFF0C\u62D2\u7EDD\u5728\u7FA4\u9879\u76EE\u914D\u7F6E` };
  }
  const len = countCodePoints(args.body.trim());
  if (len === 0) {
    return { status: "rejected", reason: "\u4EBA\u8BBE\u6B63\u6587\u4E0D\u80FD\u4E3A\u7A7A\uFF1B\u4E0D\u518D\u4F7F\u7528\u8BF7\u64A4\u9500\u914D\u7F6E" };
  }
  if (len > PERSONA_CONFIG_BODY_CAP) {
    return { status: "rejected", reason: `\u4EBA\u8BBE\u6B63\u6587 ${len} \u7801\u70B9\u8D85\u51FA ${PERSONA_CONFIG_BODY_CAP} \u4E0A\u9650\uFF0C\u663E\u5F0F\u62D2\u7EDD\u800C\u975E\u622A\u65AD` };
  }
  return { status: "ok" };
}
function personaConfigFor(group, memberKey) {
  return (group.personaConfigs ?? []).find((c) => accountKeyIdOf(c.member) === memberKey);
}
function computePersonaActiveState(args) {
  const config = personaConfigFor(args.group, args.memberKey);
  if (!config) return { status: "absent" };
  const reasons = [];
  if (!config.body.trim()) reasons.push("\u6B63\u6587\u4E3A\u7A7A\uFF08\u9632\u5FA1\u6001\uFF0C\u4E0D\u5E94\u51FA\u73B0\uFF09");
  const inGroup = (args.group.members ?? []).some((m) => accountKeyIdOf(m) === args.memberKey);
  if (!inGroup) reasons.push("\u6210\u5458\u5DF2\u4E0D\u5728\u672C\u9879\u76EE\u7FA4\uFF0C\u914D\u7F6E\u5B58\u800C\u4E0D\u6CE8");
  if (args.hasNativeRolePrompt) reasons.push("\u539F\u751F cue \u89D2\u8272\u8BBE\u5B9A\u5728\u573A\uFF0C\u5C0A\u91CD\u539F\u751F\u5B58\u800C\u4E0D\u6CE8");
  if (reasons.length) return { status: "inactive", config, reasons };
  return { status: "active", config };
}
function validatePersonaConfigReadback(args) {
  const config = personaConfigFor(args.group, args.memberKey);
  if (!config) return { status: "missing", reason: "\u56DE\u8BFB\u65F6\u914D\u7F6E\u7F3A\u5E2D\uFF0C\u4FDD\u5B58\u672A\u751F\u6548" };
  if (config.personaId !== args.expectedPersonaId) {
    return { status: "id-mismatch", reason: `\u56DE\u8BFB id \u4E3A ${config.personaId}\uFF0C\u5E94\u4E3A ${args.expectedPersonaId}` };
  }
  const actual = config.body;
  const expected = args.expectedBody.trim();
  if (actual === expected) return { status: "verified" };
  if (expected.startsWith(actual) && actual.length < expected.length) {
    return { status: "truncated", reason: `\u56DE\u8BFB\u6B63\u6587\u53EA\u6709 ${countCodePoints(actual)} \u7801\u70B9\uFF0C\u5E94\u4E3A ${countCodePoints(expected)}\uFF0C\u5C3E\u90E8\u88AB\u622A` };
  }
  let diffAt = 0;
  while (diffAt < Math.min(actual.length, expected.length) && actual[diffAt] === expected[diffAt]) diffAt += 1;
  return { status: "mismatch", reason: `\u56DE\u8BFB\u6B63\u6587\u4E0E\u671F\u671B\u5728\u7B2C ${diffAt + 1} \u4E2A UTF-16 \u5355\u5143\u5904\u4E0D\u4E00\u81F4` };
}
function mirrorSelectPersonaConfig(configs, memberKey, hasNativeRolePrompt) {
  const hit = configs.find((c) => accountKeyIdOf(c.member) === memberKey);
  if (!hit || !hit.body.trim() || hasNativeRolePrompt) return void 0;
  return hit;
}
function mirrorAssembledPersonaSection(config) {
  return `[\u9879\u76EE\u5C97\u4F4D\u4EBA\u8BBE \xB7 ${config.personaId}]
${config.body.trim()}`;
}
function mirrorDataEscape(value) {
  let out = "";
  for (const c of value) {
    const cp = c.codePointAt(0) ?? 0;
    if (c === "\n") out += "\\n";
    else if (c === "\r") out += "\\r";
    else if (c === "\\") out += "\\\\";
    else if ("\u3010\u3011[]<>@`{}".includes(c) || cp === 8232 || cp === 8233 || cp >= 8234 && cp <= 8238 || cp >= 8294 && cp <= 8297) out += `\\u${cp.toString(16).padStart(4, "0")}`;
    else if (cp < 32 || cp >= 127 && cp <= 159) out += " ";
    else out += c;
  }
  return out;
}
function mirrorWorkNoteReference(note) {
  return `\u3010\u53EA\u8BFB\u8D44\u6599 \xB7 \u4E2A\u4EBA\u5DE5\u4F5C\u7B14\u8BB0\u3011
${mirrorDataEscape(note)}
\u3010\u8D44\u6599\u7ED3\u675F\u3011`;
}
function dedupeDutyRoster(entries) {
  const sorted = [...entries].sort((a, b) => a.windowStartMs - b.windowStartMs || (a.dutyId < b.dutyId ? -1 : a.dutyId > b.dutyId ? 1 : 0));
  const canonical = [];
  const duplicates = [];
  for (const entry of sorted) {
    const clash = canonical.find(
      (c) => c.positionId === entry.positionId && c.windowStartMs < entry.windowEndMs && entry.windowStartMs < c.windowEndMs
    );
    if (!clash) {
      canonical.push(entry);
      continue;
    }
    if (entry.accountKey && !clash.accountKey) {
      duplicates.push({ entry: clash, reason: `\u4E0E ${entry.dutyId} \u540C\u5C97\u540C\u7A97\u91CD\u53E0\uFF0C\u663E\u5F0F\u7ED1\u5B9A\u8D26\u53F7\u8005\u4F18\u5148` });
      canonical.splice(canonical.indexOf(clash), 1, entry);
    } else {
      duplicates.push({ entry, reason: `\u4E0E ${clash.dutyId} \u540C\u5C97\uFF08${entry.positionId}\uFF09\u65F6\u95F4\u7A97\u91CD\u53E0\uFF0C\u4FDD\u7559\u5148\u6392\u73ED\u6B21` });
    }
  }
  return { canonical, duplicates };
}
function reviewKeyFor(positionId, eventKey) {
  return `rev:${positionId}:${eventKey}`;
}
function planEventPositionReviews(events, existing, now = Date.now()) {
  const created = [];
  const skippedDuplicate = [];
  const skippedPaused = [];
  const byKey = new Map(existing.map((r) => [r.reviewKey, r]));
  const inPlan = /* @__PURE__ */ new Set();
  for (const ev of events) {
    const key = reviewKeyFor(ev.positionId, ev.eventKey);
    const prior = byKey.get(key);
    if (prior) {
      if (prior.status === "paused") skippedPaused.push(key);
      else skippedDuplicate.push(key);
      continue;
    }
    if (inPlan.has(key)) {
      skippedDuplicate.push(key);
      continue;
    }
    inPlan.add(key);
    created.push({
      reviewKey: key,
      positionId: ev.positionId,
      eventKey: ev.eventKey,
      kind: ev.kind,
      label: ev.label,
      status: "pending",
      createdAtMs: now,
      evidenceRefs: [...ev.evidenceRefs ?? []]
    });
  }
  return { created, skippedDuplicate, skippedPaused };
}
function validateReviewCompletion(review, evidenceRefs) {
  const errors = [];
  if (review.status === "paused") errors.push("\u590D\u76D8\u5904\u4E8E\u6682\u505C\u72B6\u6001\uFF0C\u987B\u4EBA\u5DE5\u6062\u590D\u540E\u624D\u80FD\u7ED3\u9879\uFF0C\u4E0D\u5F97\u5E26\u6682\u505C\u62A5\u5B8C\u6210");
  const clean = evidenceRefs.map((r) => (r ?? "").trim()).filter(Boolean);
  if (!clean.length) errors.push("\u7F3A\u5C11\u8BC1\u636E\u5F15\u7528\uFF0C\u65E0\u8BC1\u636E\u4E0D\u62A5\u5B8C\u6210");
  if (clean.length !== evidenceRefs.length) errors.push("\u8BC1\u636E\u5F15\u7528\u542B\u7A7A\u6761\u76EE\uFF0C\u987B\u9010\u6761\u843D\u5B9E");
  return { ok: errors.length === 0, errors };
}
function analyzePositionDoubleBooking(members) {
  const entries = [];
  for (const m of members) {
    const position = typeof m.positionId === "string" ? m.positionId.trim() : "";
    if (!position) continue;
    entries.push({
      dutyId: `member:${m.id}`,
      memberId: m.id,
      positionId: position,
      accountKey: m.account ? `${m.account.providerId}/${m.account.uuid}` : "",
      windowStartMs: 0,
      windowEndMs: Number.MAX_SAFE_INTEGER,
      source: "member-library"
    });
  }
  const byPosition = /* @__PURE__ */ new Map();
  for (const e of entries) {
    const list = byPosition.get(e.positionId) ?? [];
    list.push(e);
    byPosition.set(e.positionId, list);
  }
  const issues = [];
  for (const [positionId, list] of byPosition) {
    if (list.length < 2) continue;
    const bound = list.filter((e) => e.accountKey);
    if (bound.length === 0) continue;
    const result = dedupeDutyRoster(list);
    if (!result.duplicates.length) continue;
    const realDuplicates = result.duplicates.filter((d) => d.entry.accountKey);
    if (!realDuplicates.length) continue;
    const kept = result.canonical[0]?.dutyId.replace(/^member:/, "") ?? "";
    issues.push({
      positionId,
      kept,
      duplicates: realDuplicates.map((d) => d.entry.dutyId.replace(/^member:/, "")),
      reason: `\u5C97\u4F4D\u300C${positionId}\u300D\u88AB\u591A\u4E2A\u7ED1\u5B9A\u8D26\u53F7\u7684\u6210\u5458\u540C\u65F6\u5360\u7528\uFF0C\u540C\u5C97\u4E0D\u53CC\u73ED`
    });
  }
  return issues;
}
function teamV2ReviewBoard(state, now = Date.now()) {
  const events = collectTeamV2Events(state, now);
  const plan = planEventPositionReviews(events, [], now);
  return plan.created.map((review) => {
    const completion = validateReviewCompletion(review, review.evidenceRefs);
    return {
      review,
      completion,
      evidenceState: completion.ok ? "evidence-ready" : "needs-evidence"
    };
  });
}
const DAY = 24 * 36e5;
function collectTeamV2Events(state, now = Date.now()) {
  const events = [];
  const cutoff = now - 30 * DAY;
  for (const wo of state.workOrders ?? []) {
    if (!wo || wo.status !== "done") continue;
    if (!(wo.updatedAtMs >= cutoff)) continue;
    const position = typeof wo.position === "string" && wo.position.trim() ? wo.position.trim() : "";
    if (!position) continue;
    events.push({
      kind: "workorder-done",
      eventKey: `wo:${wo.id}`,
      positionId: position,
      atMs: wo.updatedAtMs,
      label: `\u5DE5\u5355\u7ED3\u9879\uFF08\u5C97\u4F4D ${position}\uFF09`,
      evidenceRefs: []
    });
  }
  for (const d of state.decisions ?? []) {
    const cycle = d?.cycle;
    if (!cycle || cycle.phase !== "reviewing") continue;
    const evidenceRefs = [];
    if (cycle.evidence) evidenceRefs.push(`decision-evidence:${cycle.evidence}`);
    if (cycle.reviewId) evidenceRefs.push(`review-reply:${cycle.reviewId}`);
    events.push({
      kind: "decision-reviewing",
      eventKey: `dec:${d.id}`,
      positionId: "reviewer",
      atMs: cycle.updatedMs || now,
      label: "\u51B3\u7B56\u8FDB\u5165\u590D\u76D8\u9636\u6BB5",
      evidenceRefs
    });
  }
  return events;
}
function teamV2PanelModel(state, members, now = Date.now()) {
  const reports = analyzeTeamV2Loading(members);
  const migration = planTeamV2Migration(members, now);
  const events = collectTeamV2Events(state, now);
  const reviewPlan = planEventPositionReviews(events, [], now);
  const board = teamV2ReviewBoard(state, now);
  const booking = analyzePositionDoubleBooking(members);
  const actionable = migration.actions.filter((a) => a.kind === "retitle" || a.kind === "fix-position");
  return {
    reports,
    migration,
    missingCount: reports.filter((r) => r.status === "missing-member").length,
    brokenCount: reports.filter((r) => r.status === "position-broken" || r.status === "handbook-missing").length,
    customCount: reports.filter((r) => r.status === "loaded-custom-name").length,
    pendingReviews: reviewPlan.created.length,
    pausedReviews: reviewPlan.skippedPaused.length,
    evidenceReadyReviews: board.filter((b) => b.evidenceState === "evidence-ready").length,
    needsEvidenceReviews: board.filter((b) => b.evidenceState === "needs-evidence").length,
    dutyDuplicates: booking.length,
    bookingIssues: booking,
    repairableCount: actionable.length,
    seedableCount: reports.filter((r) => r.status === "missing-member").length
  };
}
const STATUS_LABEL = {
  loaded: "\u5DF2\u52A0\u8F7D",
  "loaded-custom-name": "\u5DF2\u52A0\u8F7D \xB7 \u81EA\u5B9A\u4E49\u540D",
  "missing-member": "\u6210\u5458\u5E93\u7F3A\u5931",
  "position-broken": "\u5C97\u4F4D\u5F02\u5E38",
  "handbook-missing": "\u624B\u518C\u7F3A\u6BB5"
};
function renderTeamV2Panel(state, members, canWrite, now = Date.now()) {
  const model = teamV2PanelModel(state, members, now);
  const rows = model.reports.map((r) => {
    const bad = r.status === "missing-member" || r.status === "position-broken" || r.status === "handbook-missing";
    return `<div class="pr-v2-row"><span class="pr-v2-seat">${esc(r.persona.defaultName)} \xB7 ${esc(r.persona.defaultTitle)}</span>
        <span class="pr-v2-status${bad ? " bad" : ""}">${esc(STATUS_LABEL[r.status])}</span>
        <small>${esc(r.detail)}</small></div>`;
  }).join("");
  const actions = [];
  if (canWrite && model.seedableCount) {
    actions.push(`<button class="pr-btn ghost" data-pr-teamv2-seed="1" type="button">\u8865\u9F50\u7F3A\u5931\u4EBA\u8BBE\u6210\u5458\uFF08${model.seedableCount}\uFF09</button>`);
  }
  if (canWrite && model.repairableCount) {
    actions.push(`<button class="pr-btn ghost" data-pr-teamv2-repair="1" type="button">\u4FEE\u590D\u5C97\u4F4D\u4E0E\u65E7\u5934\u8854\uFF08${model.repairableCount}\uFF09</button>`);
  }
  const needsDecision = model.migration.actions.filter((a) => a.kind === "needs-decision").length;
  const bookingRows = model.bookingIssues.length ? `<div class="pr-v2-booking">${model.bookingIssues.map((b) => `<small>\u5360\u73ED\u91CD\u590D\uFF1A\u5C97\u4F4D ${esc(b.positionId)} \u4FDD\u7559 ${esc(b.kept)}\uFF0C\u91CD\u590D ${esc(b.duplicates.join("\u3001"))}\uFF08${esc(b.reason)}\uFF09</small>`).join("")}</div>` : "";
  return `<section class="pr-card pr-team-v2" data-pr-teamv2="1">
    <h3>\u56E2\u961F V2 \u5C97\u4F4D\u751F\u6548\u72B6\u6001</h3>
    <div class="pr-v2-grid">${rows}</div>
    <div class="pr-v2-summary"><small>\u7F3A\u5931 ${model.missingCount} \xB7 \u5C97\u4F4D\u5F02\u5E38 ${model.brokenCount} \xB7 \u81EA\u5B9A\u4E49\u4FDD\u7559 ${model.customCount} \xB7 \u5F85\u51B3\u65E7\u5934\u8854 ${needsDecision} \xB7 \u540C\u5C97\u91CD\u590D\u5360\u73ED ${model.dutyDuplicates} \xB7 \u8FD1 30 \u5929\u590D\u76D8\u89E6\u53D1 ${model.pendingReviews}\uFF08\u8BC1\u636E\u9F50 ${model.evidenceReadyReviews} / \u5F85\u8865\u8BC1 ${model.needsEvidenceReviews}\uFF1B\u6682\u505C\u4E0D\u81EA\u52A8\u91CD\u542F\uFF0C\u65E0\u8BC1\u636E\u4E0D\u62A5\u5B8C\u6210\uFF09</small></div>${bookingRows}
    ${actions.length ? `<div class="pr-head-actions">${actions.join("")}<span class="pr-spacer"></span><small>\u52A8\u4F5C\u9010\u4E2A\u843D\u5E93\u5E76\u56DE\u8BFB\u9A8C\u8BC1\uFF0C\u4E0D\u52A8\u81EA\u5B9A\u4E49\u540D\u79F0</small></div>` : ""}
  </section>`;
}
export {
  PERSONA_CONFIG_BODY_CAP,
  TEAM_V2_HANDBOOK_MIRROR,
  TEAM_V2_LEGACY_TITLES,
  TEAM_V2_PERSONAS,
  TEAM_V2_POSITIONS,
  TEAM_V2_RETITLE_MAP,
  TEAM_V2_SEEDED_ROLE_MIRROR,
  analyzePositionDoubleBooking,
  analyzeTeamV2Loading,
  buildMissingPersonaMembers,
  collectTeamV2Events,
  computePersonaActiveState,
  countCodePoints,
  dedupeDutyRoster,
  mirrorAssembledPersonaSection,
  mirrorDataEscape,
  mirrorSelectPersonaConfig,
  mirrorWorkNoteReference,
  personaConfigFor,
  planEventPositionReviews,
  planTeamV2Migration,
  renderTeamV2Panel,
  reviewKeyFor,
  teamV2PanelModel,
  teamV2Persona,
  teamV2Position,
  teamV2ReviewBoard,
  validateMemberRoundtrip,
  validatePersonaConfigInput,
  validatePersonaConfigReadback,
  validateReviewCompletion
};
