import { handleEstimateMemory, handleGetMemoryContext } from "./memory.js";
import { handleListDataGroups } from "./groups.js";
import {
  handlerAlignOp, handlerCompareCardChunks, handlerCompareCards, handlerCompareChunks,
  handlerCompareHostApis, handlerGetComm, handlerGetHostApis, handlerGetHotOps,
  handlerGetModuleBreakdown, handlerGetOpInstances, handlerGetOverview, handlerListCards,
  handlerSearchHostApis, handlerSearchOps,
} from "./profiling.js";
import { handlerGetSchedulerContext, handlerGetServiceLogContext, handlerSimulateScheduler } from "./scheduler.js";
import { handlerGetHostContext } from "./host.js";
import { handleSearchCommunityPrs } from "./community.js";
import { handleActivateSkill, handleListSkills, handleReadSkillFile, handleSkillDetect } from "./skills.js";
import {
  handleApplyMemoryParams, handleApplySchedulerParams, handleBindWebGroup, handleGetWebContext,
  handleGetWorkbenchMounts, handleLocateWeb, handlePairWebSession,
} from "./web.js";

export const HANDLERS = {
  list_data_groups: handleListDataGroups,
  get_memory_context: handleGetMemoryContext,
  estimate_memory: handleEstimateMemory,
  get_overview: handlerGetOverview,
  get_module_breakdown: handlerGetModuleBreakdown,
  get_hot_ops: handlerGetHotOps,
  search_ops: handlerSearchOps,
  compare_chunks: handlerCompareChunks,
  list_cards: handlerListCards,
  get_comm: handlerGetComm,
  compare_cards: handlerCompareCards,
  compare_card_chunks: handlerCompareCardChunks,
  get_op_instances: handlerGetOpInstances,
  align_op: handlerAlignOp,
  get_host_apis: handlerGetHostApis,
  search_host_apis: handlerSearchHostApis,
  compare_host_apis: handlerCompareHostApis,
  get_servicelog_context: handlerGetServiceLogContext,
  get_scheduler_context: handlerGetSchedulerContext,
  simulate_scheduler: handlerSimulateScheduler,
  get_host_context: handlerGetHostContext,
  search_community_prs: handleSearchCommunityPrs,
  list_skills: handleListSkills,
  activate_skill: handleActivateSkill,
  read_skill_file: handleReadSkillFile,
  skill_detect: handleSkillDetect,
  pair_web_session: handlePairWebSession,
  get_web_context: handleGetWebContext,
  get_workbench_mounts: handleGetWorkbenchMounts,
  bind_web_group: handleBindWebGroup,
  locate_web: handleLocateWeb,
  apply_scheduler_params: handleApplySchedulerParams,
  apply_memory_params: handleApplyMemoryParams,
};
