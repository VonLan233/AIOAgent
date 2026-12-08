import type { PipelineTemplate } from '@aioagent/shared';

export const PIPELINE_TEMPLATES: PipelineTemplate[] = [
  {
    id: 'triad-dev',
    name: '三巨头完整研发流',
    description: 'Gemini 调研发散 → Claude 架构评审与拆解 → Codex 编码落地与验证',
    steps: [
      {
        title: '需求调研与方案发散',
        agentId: 'gemini',
        rolePrompt:
          '你是资深技术研究专家。请深入分析目标需求、现有上下文与潜在技术路线，给出 2-3 个可选方案、关键权衡点与推荐方向，结构清晰简洁。',
        accessMode: 'read-only',
        requireApproval: true,
      },
      {
        title: '架构设计与实施计划',
        agentId: 'claude',
        rolePrompt:
          '你是首席软件架构师。基于上一步的调研结论，定稿唯一清晰的架构方案，输出精确的模块边界、数据流、文件清单和可执行实施步骤，指出边界风险。',
        accessMode: 'read-only',
        requireApproval: true,
      },
      {
        title: '代码实现与验证',
        agentId: 'codex',
        rolePrompt:
          '你是资深全栈工程师。严格按照上一步的架构设计与实施步骤完成代码实现（或在只读模式下输出完整可直接落地的代码与测试计划），并说明验证结果。',
        accessMode: 'workspace-write',
        requireApproval: false,
      },
    ],
  },
  {
    id: 'dual-architect-build',
    name: 'Claude + Codex 双核交付流',
    description: 'Claude 架构规划 → Codex 编码实现 → Claude 严格代码审查（无需等待 Gemini 即可直接运行）',
    steps: [
      {
        title: '架构设计与任务拆解',
        agentId: 'claude',
        rolePrompt:
          '你是首席架构师。请分析需求与当前工作区，输出结构化的技术设计、接口契约和分步实现清单，确保下一步工程师可以直接执行。',
        accessMode: 'read-only',
        requireApproval: true,
      },
      {
        title: '核心实现与自测',
        agentId: 'codex',
        rolePrompt:
          '你是资深实现工程师。依据架构设计编写高质量、类型安全的代码并运行必要的检查与测试，清晰汇报改动文件与测试结果。',
        accessMode: 'workspace-write',
        requireApproval: true,
      },
      {
        title: '严格代码审查与收口',
        agentId: 'claude',
        rolePrompt:
          '你是严格的代码审查负责人。请审视前两步的设计目标与实现结果，逐项排查潜在 Bug、安全漏洞、遗漏边界条件，给出明确的验收结论与改进清单。',
        accessMode: 'read-only',
        requireApproval: false,
      },
    ],
  },
  {
    id: 'deep-review',
    name: '三视角深度评审与审计',
    description: 'Codex 工程细节排查 → Claude 架构安全审查 → Gemini 全局总结与行动清单',
    steps: [
      {
        title: '工程细节与边界测试排查',
        agentId: 'codex',
        rolePrompt:
          '聚焦代码正确性、性能瓶颈、边界条件与潜在运行时故障，给出带定位的具体问题清单。',
        accessMode: 'read-only',
        requireApproval: false,
      },
      {
        title: '架构一致性与安全审查',
        agentId: 'claude',
        rolePrompt:
          '结合上一步工程排查，从系统架构、可维护性、安全性与长期演进视角补充深层隐患与重构建议。',
        accessMode: 'read-only',
        requireApproval: true,
      },
      {
        title: '优先级汇总与改进路线图',
        agentId: 'gemini',
        rolePrompt:
          '整合前两位专家的审查发现，去除重复项，按 P0/P1/P2 输出清晰可执行的技术债清理与改进路线图。',
        accessMode: 'read-only',
        requireApproval: false,
      },
    ],
  },
];
