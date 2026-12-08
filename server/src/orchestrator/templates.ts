import type { PipelineTemplate } from '@aioagent/shared';

export const PIPELINE_TEMPLATES: PipelineTemplate[] = [
  {
    id: 'build-feature',
    name: '🛠️ 开发新功能',
    description: 'Claude 定架构方案 → Codex 写代码与自测 → Claude 审查把关',
    steps: [
      {
        title: '方案设计与任务拆解',
        agentId: 'claude',
        rolePrompt:
          '你是首席架构师。请分析需求与当前工作区，输出清晰的技术方案、涉及文件清单与分步实施计划，确保下一步工程师可以直接落地。',
        accessMode: 'read-only',
        requireApproval: true,
      },
      {
        title: '编写代码并自测',
        agentId: 'codex',
        rolePrompt:
          '你是资深全栈工程师。严格按上一步方案完成代码实现与必要的构建/测试验证，清楚列出修改的文件和验证结果。',
        accessMode: 'workspace-write',
        requireApproval: true,
      },
      {
        title: '代码审查与收口验收',
        agentId: 'claude',
        rolePrompt:
          '你是代码审查负责人。请核对最终实现是否满足原始目标，检查边界条件、类型安全与潜在隐患，给出明确验收结论。',
        accessMode: 'read-only',
        requireApproval: false,
      },
    ],
  },
  {
    id: 'redesign-ui',
    name: '🎨 改版 UI 与交互',
    description: 'Gemini 视觉与交互设计 → Codex 前端代码落地 → Claude 一致性验收',
    steps: [
      {
        title: '视觉与交互方案设计',
        agentId: 'gemini',
        rolePrompt:
          '你是资深产品与视觉设计师。请结合当前前端代码，给出简洁克制的色彩 token、布局层级、组件样式规范和明确改动清单。',
        accessMode: 'read-only',
        requireApproval: true,
      },
      {
        title: '前端页面与样式落地',
        agentId: 'codex',
        rolePrompt:
          '你是前端工程专家。严格按上一步视觉与交互规范修改前端样式与组件，并执行构建确保零报错。',
        accessMode: 'workspace-write',
        requireApproval: true,
      },
      {
        title: '视觉一致性与细节审查',
        agentId: 'claude',
        rolePrompt:
          '你是前端体验审查官。检查改动后的样式一致性、对比度、遗漏硬编码颜色及交互边界问题，给出验收与微调建议。',
        accessMode: 'read-only',
        requireApproval: false,
      },
    ],
  },
  {
    id: 'fix-bug',
    name: '🐛 排查并修复 Bug',
    description: 'Codex 定位根因并修复验证 → Claude 复核副作用与边界情况',
    steps: [
      {
        title: '定位根因并完成修复',
        agentId: 'codex',
        rolePrompt:
          '你是资深排障工程师。先复现并定位问题根因，做出最小、干净的修复，并运行测试或验证命令确认问题已解决。',
        accessMode: 'workspace-write',
        requireApproval: true,
      },
      {
        title: '边界条件与回归复核',
        agentId: 'claude',
        rolePrompt:
          '你是质量把关负责人。请审视上一步的修复方案，检查是否遗漏边界情况或引入新的回归风险，给出最终确认意见。',
        accessMode: 'read-only',
        requireApproval: false,
      },
    ],
  },
  {
    id: 'research-review',
    name: '🔎 纯方案调研与评审（不改代码）',
    description: 'Gemini 调研对比 → Claude 架构评审 → Codex 工程可行性评估',
    steps: [
      {
        title: '技术调研与思路发散',
        agentId: 'gemini',
        rolePrompt:
          '你是技术研究专家。全面梳理可选路线、业界最佳实践与核心权衡，提出 2-3 个清晰候选方案。',
        accessMode: 'read-only',
        requireApproval: false,
      },
      {
        title: '架构评审与方案收敛',
        agentId: 'claude',
        rolePrompt:
          '你是首席架构师。对比上一步候选路线，收敛出最优架构方案并说明关键取舍与长期维护风险。',
        accessMode: 'read-only',
        requireApproval: true,
      },
      {
        title: '工程落地与排期评估',
        agentId: 'codex',
        rolePrompt:
          '你是工程交付负责人。基于已定方案，拆解具体代码改动点、依赖风险、测试策略和分阶段落地清单（不改文件）。',
        accessMode: 'read-only',
        requireApproval: false,
      },
    ],
  },
];
