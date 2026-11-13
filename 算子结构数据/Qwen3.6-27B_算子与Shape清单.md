# Qwen3.6-27B 算子与 Shape 清单

- 数据来源：`kernel_details.csv`（hjb_store_yyh_store_huawei_from_950pr_27B1101TP2 / rank0_107837_20261101100252091_ascend_pt）
- 数据规模：163302 条 kernel 记录，75 个算子，251 个「算子 × Shape」组合
- 通信算子：42602 个 `hcom_*` 唯一名（每次调用带独立序号后缀）已归并为 `hcom_allReduce` / `hcom_allGather`
- 另含 195 种 `sk_*` 静态图融合超算子（42900 条记录，占 26.27%），名称过长不单列，见同名 `.csv`
- 场景：TP=2（tp 组 [0,1]，本文件为 rank0）、Ascend 950PR、vLLM-Ascend、torch_npu 2.10.0.post7 / CANN 9.2.1
- 模型：Qwen3.6-27B（稠密，无 MoE）；hidden=5120、vocab=248320（TP2 分片后单卡 lm_head 为 124160）、intermediate=17408（单卡 8704，SwiGlu 17408→8704）、GDN 线性注意力 24 v-heads×128 + M-RoPE 全注意力、KV cache 量化（含 `_scatter_k_scale_kernel`）
- Shape 表示：`a,b,c` 为一个 tensor 的维度，多个入参用 `;` 分隔，`∅` 为空/可选入参，`N/A` 为未采集（HCCL 通信算子不采集形状）
- 每格最多列 3 种高频 Shape，完整清单见同名 `.csv`

| # | 算子名称 | Type | 调用次数 | 占比 | 输入 Shape | 输出 Shape |
|---:|---|---|---:|---:|---|---|
| 1 | `hcom_allReduce` | hcom_allReduce | 42373 | 25.95% | `N/A` | `N/A` |
| 2 | `l2norm_fwd_kernel2` | l2norm_fwd_kernel2 | 21888 | 13.40% | `N/A`<br>`504,128`<br>`496,128` | `N/A`<br>`504,128`<br>`496,128` |
| 3 | `_layer_norm_fwd_1pass_kernel_npu` | _layer_norm_fwd_1pass_kernel_npu | 10944 | 6.70% | `N/A`<br>`26376,128; 128; 26376,128`<br>`26352,128; 128; 26352,128` | `N/A`<br>`26376,128; 26376`<br>`26352,128; 26352` |
| 4 | `fused_gdn_gating_kernel` | fused_gdn_gating_kernel | 10944 | 6.70% | `N/A`<br>`24; 1099,24; 1099,24`<br>`24; 1098,24; 1098,24` | `N/A`<br>`1,1099,24; 1,1099,24`<br>`1,1098,24; 1,1098,24` |
| 5 | `_scatter_k_scale_kernel` | _scatter_k_scale_kernel | 3648 | 2.23% | `N/A`<br>`1099,2,4,2; 1099; 1099; 1099`<br>`1098,2,4,2; 1098; 1098; 1098` | `N/A`<br>`8466,2,32,4,16,2` |
| 6 | `split_qkv_rmsnorm_mrope_kernel` | split_qkv_rmsnorm_mrope_kernel | 3648 | 2.23% | `N/A`<br>`1099,7168; 256; 256; 3,1099,64`<br>`1098,7168; 256; 256; 3,1098,64` | `N/A`<br>`1099,3072`<br>`1098,3072` |
| 7 | `aclnnMatmul_MatMulV3Common_MatMulV3` | MatMulV3 | 2660 | 1.63% | `1099,3072; 5120,3072`<br>`1099,5120; 17408,5120`<br>`1099,8704; 5120,8704`<br>*…共 14 种* | `1099,5120`<br>`1099,17408`<br>`1099,8192`<br>*…共 12 种* |
| 8 | `aclnnInplaceCopy_SliceAiCore_Slice` | Slice | 2304 | 1.41% | `63,5120; 2; 2`<br>`1099,48; 2; 2`<br>`1099,64,128; 3; 3`<br>*…共 6 种* | `1099,24`<br>`63,1024`<br>`63,3072`<br>*…共 8 种* |
| 9 | `aclnnInplaceCopy_TensorMoveAiCore_TensorMove` | TensorMove | 1344 | 0.82% | `64,5120`<br>`1099,24,128`<br>`3376128`<br>*…共 10 种* | `64,5120`<br>`1099,24,128`<br>`3376128`<br>*…共 10 种* |
| 10 | `aclnnAdds_AddAiCore_Add` | Add | 1288 | 0.79% | `5120; ∅`<br>`256; ∅` | `5120`<br>`256` |
| 11 | `AivKernel` | hcom_allReduce | 1252 | 0.77% | `N/A` | `N/A` |
| 12 | `aclnnChunkGatedDeltaRuleFwd_TransposeAiCore_Transpose` | Transpose | 1152 | 0.71% | `1,1036,24; 3`<br>`1,24,1036; 3` | `1,24,1036`<br>`1,1036,24` |
| 13 | `aclnnAddRmsNorm_AddRmsNorm_AddRmsNorm` | AddRmsNorm | 1024 | 0.63% | `1099,5120; 1099,5120; 5120`<br>`1098,5120; 1098,5120; 5120` | `1099,5120; 1099,1; 1099,5120`<br>`1098,5120; 1098,1; 1098,5120` |
| 14 | `aclnnSub_SubAiCore_Sub` | Sub | 960 | 0.59% | `64; 64`<br>`63; 63`<br>`1099; 1099`<br>*…共 5 种* | `64`<br>`63`<br>`1099`<br>*…共 5 种* |
| 15 | `aclnnIndex_IndexAiCore_Index` | Index | 812 | 0.50% | `64; 1; 1; 64`<br>`64,5120; 1; 2; 64`<br>`1048576,64; 1; 3; 3,1099`<br>*…共 10 种* | `64`<br>`64,5120`<br>`3,1099,64`<br>*…共 6 种* |
| 16 | `CausalConv1d` | CausalConv1d | 768 | 0.47% | `1036,5120; 4,5120; ∅; 4233,3,5120; 2; 1; 1; ∅; ∅; ∅; ∅; ∅`<br>`63,5120; 4,5120; ∅; 4233,3,5120; 64; 63; ∅; ∅; ∅; ∅; ∅; ∅`<br>`62,5120; 4,5120; ∅; 4233,3,5120; 63; 62; ∅; ∅; ∅; ∅; ∅; ∅` | `40,1036,128`<br>`63,5120`<br>`62,5120` |
| 17 | `aclnnContiguous_SliceAiCore_Slice` | Slice | 768 | 0.47% | `1099,8192; 2; 2`<br>`1098,8192; 2; 2` | `1036,5120`<br>`63,5120`<br>`62,5120` |
| 18 | `aclnnInplaceZero_ZerosLikeAiCore_ZerosLike` | ZerosLike | 612 | 0.37% | `1099,24,128`<br>`64`<br>`1098,24,128`<br>*…共 4 种* | `1099,24,128`<br>`64`<br>`1098,24,128`<br>*…共 4 种* |
| 19 | `SwiGlu` | SwiGlu | 512 | 0.31% | `1099,17408`<br>`1098,17408` | `1099,8704`<br>`1098,8704` |
| 20 | `_gather_ssm_states_kernel` | _gather_ssm_states_kernel | 384 | 0.24% | `4233,24,128,128; 1; 1` | `1,24,128,128` |
| 21 | `_scatter_ssm_states_kernel` | _scatter_ssm_states_kernel | 384 | 0.24% | `1; 1,24,128,128` | `4233,24,128,128` |
| 22 | `aclnnCat_ConcatD_ConcatD` | ConcatD | 384 | 0.24% | `1,63,24,128; 1,1036,24,128`<br>`1,62,24,128; 1,1036,24,128` | `1,1099,24,128`<br>`1,1098,24,128` |
| 23 | `aclnnChunkGatedDeltaRuleFwd_CastAiCore_Cast` | Cast | 384 | 0.24% | `1,1036,24` | `1,1036,24` |
| 24 | `aclnnChunkGatedDeltaRuleFwd_ChunkFwdH_ChunkFwdH` | ChunkFwdH | 384 | 0.24% | `1,8,1036,128; 1,24,1036,128; 1,24,1036,128; 1,24,1036; 1,24,128,128; 2; 34` | `1,17,24,128,128; 1,24,1036,128; 393216` |
| 25 | `aclnnChunkGatedDeltaRuleFwd_ChunkFwdO_ChunkFwdO` | ChunkFwdO | 384 | 0.24% | `1,8,1036,128; 1,8,1036,128; 1,24,1036,128; 1,17,24,128,128; 1,24,1036; 2; 34` | `3182592` |
| 26 | `aclnnChunkGatedDeltaRuleFwd_ChunkGatedDeltaRuleFwdPrepare_ChunkGatedDeltaRuleFwdPrepare` | ChunkGatedDeltaRuleFwdPrepare | 384 | 0.24% | `1,8,1036,128; 1,8,1036,128; 1,24,1036,128; 1,24,1036; 1,24,1036; 2; 34` | `1,24,1036; 1,24,1036,128; 1,24,1036,128; 1,24,1036,64; 1,8,1036,128; 1,8,1036,128; 1,8,1036; 1,8,1036; 1,24,1036` |
| 27 | `aclnnInplaceCopy_BroadcastToAiCore_BroadcastTo` | BroadcastTo | 384 | 0.24% | `2,16,1,16,1; 6` | `2,2,16,8,16,2` |
| 28 | `aclnnInplaceCopy_ViewCopyAiCore_ViewCopy` | ViewCopy | 384 | 0.24% | `222822400; 6; 6; 1; 2,2,16,8,16,2; 6; 6; 1` | `222822400` |
| 29 | `aclnnRecurrentGatedDeltaRule_RecurrentGatedDeltaRule_RecurrentGatedDeltaRule` | RecurrentGatedDeltaRule | 384 | 0.24% | `63,8,128; 63,8,128; 63,24,128; 63,24; 4233,24,128,128; 64; 63; 63,24`<br>`62,8,128; 62,8,128; 62,24,128; 62,24; 4233,24,128,128; 63; 62; 62,24` | `63,24,128; 4233,24,128,128`<br>`62,24,128; 4233,24,128,128` |
| 30 | `aclnnMul_MulAiCore_Mul` | Mul | 356 | 0.22% | `64; 64`<br>`3376128; 3376128`<br>`3373056; 3373056`<br>*…共 6 种* | `64`<br>`1099,3072`<br>`1098,3072`<br>*…共 6 种* |
| 31 | `aclnnInplaceFillScalar_FillAiCore_Fill` | Fill | 257 | 0.16% | `1; ∅` | `64`<br>`1`<br>`63` |
| 32 | `DynamicMxQuant` | DynamicMxQuant | 256 | 0.16% | `1099,12,256`<br>`1099,2,256`<br>`1098,12,256`<br>*…共 4 种* | `1099,12,256; 1099,12,4,2`<br>`1099,2,256; 1099,2,4,2`<br>`1098,12,256; 1098,12,4,2`<br>*…共 4 种* |
| 33 | `HcclLaunchAicpuKernel` | HcclLaunchAicpuKernel | 228 | 0.14% | `N/A` | `N/A` |
| 34 | `_categorical_prepare_mass_kernel` | _categorical_prepare_mass_kernel | 228 | 0.14% | `64,248320`<br>`63,248320` | `64,31; 64,31; 64,31; 64,31,8`<br>`63,31; 63,31; 63,31; 63,31,8` |
| 35 | `_categorical_sample_kernel` | _categorical_sample_kernel | 228 | 0.14% | `64,31; 64,31; 64,31; 64,31,8`<br>`63,31; 63,31; 63,31; 63,31,8` | `64`<br>`63` |
| 36 | `_combine_sampled_and_draft_tokens_kernel` | _combine_sampled_and_draft_tokens_kernel | 228 | 0.14% | `64; 64,1; 65; 64`<br>`63; 64,1; 65; 64`<br>`63; 64,1; 64; 63` | `2048` |
| 37 | `_compute_slot_mappings_kernel` | _compute_slot_mappings_kernel | 228 | 0.14% | `64; 65; 64; 4; 4`<br>`63; 65; 64; 4; 4`<br>`64; 65; 1099; 4; 4`<br>*…共 4 种* | `N/A` |
| 38 | `_gather_block_tables_kernel` | _gather_block_tables_kernel | 228 | 0.14% | `64; 4; 4; 4`<br>`63; 4; 4; 4` | `4` |
| 39 | `_get_num_sampled_and_rejected_kernel` | _get_num_sampled_and_rejected_kernel | 228 | 0.14% | `64; 64; 65`<br>`63; 64; 64`<br>`63; 63; 64` | `64; 64`<br>`63; 63` |
| 40 | `_post_update_kernel` | _post_update_kernel | 228 | 0.14% | `64; 64; 64,248320`<br>`63; 64; 64,248320` | `64; 64,1` |
| 41 | `_prepare_pos_seq_lens_kernel` | _prepare_pos_seq_lens_kernel | 228 | 0.14% | `64; 65; 64`<br>`63; 65; 64`<br>`63; 64; 64` | `2048; 64` |
| 42 | `_prepare_rope_positions_kernel` | _prepare_rope_positions_kernel | 228 | 0.14% | `192,6144; 64; 64; 65`<br>`192,6144; 64; 63; 65`<br>`192,6144; 64; 63; 64` | `3,2049` |
| 43 | `_scatter_num_accepted_kernel` | _scatter_num_accepted_kernel | 228 | 0.14% | `64; 64`<br>`63; 63` | `64` |
| 44 | `aclnnArange_ArangeAiCore_Range` | Range | 228 | 0.14% | `∅; ∅; ∅` | `65`<br>`64` |
| 45 | `aclnnBitwiseAndTensor_LogicalAndAiCore_LogicalAnd` | LogicalAnd | 228 | 0.14% | `64; 64`<br>`63; 63`<br>`1099; 1099`<br>*…共 4 种* | `64`<br>`63`<br>`1099`<br>*…共 4 种* |
| 46 | `aclnnBitwiseNot_LogicalNotAiCore_LogicalNot` | LogicalNot | 228 | 0.14% | `64`<br>`63`<br>`1099`<br>*…共 4 种* | `64`<br>`63`<br>`1099`<br>*…共 4 种* |
| 47 | `aclnnEmbedding_GatherV2AiCore_GatherV2` | GatherV2 | 228 | 0.14% | `124160,5120; 64; 1`<br>`124160,5120; 63; 1`<br>`124160,5120; 1099; 1`<br>*…共 4 种* | `64,5120`<br>`63,5120`<br>`1099,5120`<br>*…共 4 种* |
| 48 | `aclnnGeScalar_GreaterEqual_GreaterEqual` | GreaterEqual | 228 | 0.14% | `64; ∅`<br>`63; ∅`<br>`1099; ∅`<br>*…共 4 种* | `64`<br>`63`<br>`1099`<br>*…共 4 种* |
| 49 | `aclnnInplaceCopy_TransposeAiCore_Transpose` | Transpose | 228 | 0.14% | `2,64,124160; 3`<br>`2,63,124160; 3` | `64,2,124160`<br>`63,2,124160` |
| 50 | `aclnnInplaceMaskedFillScalar_MaskedFillAiCore_MaskedFill` | MaskedFill | 228 | 0.14% | `64,5120; 64,1; ∅`<br>`63,5120; 63,1; ∅`<br>`1099,5120; 1099,1; ∅`<br>*…共 4 种* | `64,5120`<br>`63,5120`<br>`1099,5120`<br>*…共 4 种* |
| 51 | `aclnnLtScalar_LessAiCore_Less` | Less | 228 | 0.14% | `64; ∅`<br>`63; ∅`<br>`1099; ∅`<br>*…共 4 种* | `64`<br>`63`<br>`1099`<br>*…共 4 种* |
| 52 | `aclnnMul_CastAiCore_Cast` | Cast | 228 | 0.14% | `64`<br>`63`<br>`1099`<br>*…共 4 种* | `64`<br>`63`<br>`1099`<br>*…共 4 种* |
| 53 | `aclnnMuls_CastAiCore_Cast` | Cast | 228 | 0.14% | `64`<br>`63`<br>`1099`<br>*…共 4 种* | `64`<br>`63`<br>`1099`<br>*…共 4 种* |
| 54 | `aclnnMuls_MulAiCore_Mul` | Mul | 228 | 0.14% | `64; ∅`<br>`63; ∅`<br>`1099; ∅`<br>*…共 4 种* | `64`<br>`63`<br>`1099`<br>*…共 4 种* |
| 55 | `aclnnSub_CastAiCore_Cast` | Cast | 228 | 0.14% | `64`<br>`63`<br>`1099`<br>*…共 4 种* | `64`<br>`63`<br>`1099`<br>*…共 4 种* |
| 56 | `hcom_allGather` | hcom_allGather_AicpuKernel | 228 | 0.14% | `N/A` | `N/A` |
| 57 | `Cummax` | Cummax | 220 | 0.13% | `N/A` | `N/A` |
| 58 | `QuantFlashAttnMetadata` | QuantFlashAttnMetadata | 220 | 0.13% | `N/A` | `N/A` |
| 59 | `QuantFlashAttn` | QuantFlashAttn | 128 | 0.08% | `1099,12,256; 8466,2,8,512,32; 8466,2,8,512,32; 1099,12,4,2; 8466,2,32,4,16,2; 8466,2,16,8,16,2; 64,12; ∅; 65; ∅; ∅; 64; ∅; 2048,2048; 2,1036288`<br>`1098,12,256; 8466,2,8,512,32; 8466,2,8,512,32; 1098,12,4,2; 8466,2,32,4,16,2; 8466,2,16,8,16,2; 63,12; ∅; 64; ∅; ∅; 63; ∅; 2048,2048; 2,1019904` | `1099,12,256; ∅`<br>`1098,12,256; ∅` |
| 60 | `aclnnAscendQuantV3_AscendQuantV2Aicore_AscendQuantV2` | AscendQuantV2 | 128 | 0.08% | `1099,512; 512`<br>`1098,512; 512` | `1099,512`<br>`1098,512` |
| 61 | `aclnnIndex_SliceAiCore_Slice` | Slice | 128 | 0.08% | `3,2049; 2; 2` | `3,1099`<br>`3,1098` |
| 62 | `aclnnScatterPaKvCache_ScatterPaKvCache_ScatterPaKvCache` | ScatterPaKvCache | 128 | 0.08% | `562688; 222822400; 1099; 562688; 222552064`<br>`562688; 4235427840; 1099; 562688; 4235157504`<br>`562688; 3953065984; 1099; 562688; 3952795648`<br>*…共 32 种* | `222822400; 222552064`<br>`4235427840; 4235157504`<br>`3953065984; 3952795648`<br>*…共 16 种* |
| 63 | `aclnnSigmoid_SigmoidAiCore_Sigmoid` | Sigmoid | 128 | 0.08% | `1099,3072`<br>`1098,3072` | `1099,3072`<br>`1098,3072` |
| 64 | `_apply_write_kernel` | _apply_write_kernel | 48 | 0.03% | `1; 1; 1; 1`<br>`4; 4; 1; 1`<br>`1; 1; 1036; 1`<br>*…共 5 种* | `4`<br>`64`<br>`64,6144`<br>*…共 4 种* |
| 65 | `_zero_kv_blocks_kernel` | _zero_kv_blocks_kernel | 48 | 0.03% | `32; 32; 32; 1`<br>`32; 32; 32; 2` | `32` |
| 66 | `aclnnClamp_ClipByValueV2AiCore_ClipByValueV2` | ClipByValueV2 | 24 | 0.01% | `64; ∅; ∅`<br>`1099; ∅; ∅`<br>`65; ∅; ∅`<br>*…共 5 种* | `64`<br>`1099`<br>`65`<br>*…共 5 种* |
| 67 | `aclnnGtScalar_GreaterAiCore_Greater` | Greater | 24 | 0.01% | `64; ∅`<br>`63; ∅` | `64`<br>`63` |
| 68 | `aclnnSubs_SubAiCore_Sub` | Sub | 24 | 0.01% | `2; ∅` | `2` |
| 69 | `aclnnFloorDivides_FloorDivAiCore_FloorDiv` | FloorDiv | 16 | 0.01% | `1099; ∅`<br>`1098; ∅` | `1099`<br>`1098` |
| 70 | `aclnnRemainderTensorScalar_FloorModAiCore_FloorMod` | FloorMod | 16 | 0.01% | `1099; ∅`<br>`1098; ∅` | `1099`<br>`1098` |
| 71 | `RmsNorm` | RmsNorm | 8 | 0.00% | `1099,5120; 5120`<br>`1098,5120; 5120` | `1099,5120; 1099,1`<br>`1098,5120; 1098,1` |
| 72 | `_prepare_prefill_inputs_kernel` | _prepare_prefill_inputs_kernel | 8 | 0.00% | `64; 65; 64,6144`<br>`63; 64; 64,6144` | `2048; 1,64` |
| 73 | `aclnnCummax_CummaxAiCpu_Cummax` | Cummax | 8 | 0.00% | `65`<br>`64` | `65; 65`<br>`64; 64` |
| 74 | `aclnnInplaceCopy_CastAiCore_Cast` | Cast | 8 | 0.00% | `1099`<br>`1098` | `1099`<br>`1098` |
| 75 | `aclnnQuantFlashAttnMetadata_QuantFlashAttnMetadata_QuantFlashAttnMetadata` | QuantFlashAttnMetadata | 8 | 0.00% | `65; 64`<br>`64; 63` | `2072576`<br>`2039808` |
