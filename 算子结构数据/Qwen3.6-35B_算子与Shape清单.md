# Qwen3.6-35B 算子与 Shape 清单

- 数据来源：`kernel_details.csv`（profilling-qwen36-35b-128k2k-con6 / dp0_pp0_tp0_dcp0_ep0_rank0_550200_20261106133518152_ascend_pt）
- 数据规模：480574 条 kernel 记录，90 个算子，1401 个「算子 × Shape」组合
- 另含 862 种 `sk_*` 静态图融合超算子（145810 条记录，占 30.34%），名称过长不单列，见同名 `.csv`
- 场景：128K 输入 / 2K 输出、并发 6、单卡（dp0_pp0_tp0_dcp0_ep0），故无 HCCL 通信算子
- Shape 表示：`a,b,c` 为一个 tensor 的维度，多个入参用 `;` 分隔，`∅` 为空/可选入参，`N/A` 为未采集
- 少数 in-place 算子（如 `ScatterPaKvCache`/`TensorMove`）的 Shape 记为展平元素数或地址偏移，属 aclnn 采集方式所致
- 每格最多列 3 种高频 Shape，完整清单见同名 `.csv`

| # | 算子名称 | Type | 调用次数 | 占比 | 输入 Shape | 输出 Shape |
|---:|---|---|---:|---:|---|---|
| 1 | `aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3` | QuantBatchMatmulV3 | 93912 | 19.54% | `24,4096; 64,256,16,32; 64,2048,2; 24,64,2`<br>`24,2048; 32,128,16,32; 32,1024,2; 24,32,2`<br>`24,512; 64,32,16,32; 8,2048,2; 24,8,2`<br>*…共 88 种* | `24,2048`<br>`24,1024`<br>`24,12288`<br>*…共 70 种* |
| 2 | `l2norm_fwd_kernel2` | l2norm_fwd_kernel2 | 32640 | 6.79% | `N/A`<br>`192,128`<br>`128,128`<br>*…共 6 种* | `N/A`<br>`192,128`<br>`128,128`<br>*…共 6 种* |
| 3 | `_layer_norm_fwd_1pass_kernel_npu` | _layer_norm_fwd_1pass_kernel_npu | 16380 | 3.41% | `N/A`<br>`516480,128; 128; 516480,128`<br>`516352,128; 128; 516352,128`<br>*…共 14 种* | `N/A`<br>`516480,128; 516480`<br>`516352,128; 516352`<br>*…共 14 种* |
| 4 | `fused_gdn_gating_kernel` | fused_gdn_gating_kernel | 16380 | 3.41% | `N/A`<br>`32; 16140,32; 16140,32`<br>`32; 16136,32; 16136,32`<br>*…共 14 种* | `N/A`<br>`1,16140,32; 1,16140,32`<br>`1,16136,32; 1,16136,32`<br>*…共 14 种* |
| 5 | `aclnnIndexSelect_GatherV2AiCore_GatherV2` | GatherV2 | 12288 | 2.56% | `6,4; 6; 1`<br>`6; 6; 1`<br>`1,16140,32; 12; 1`<br>*…共 75 种* | `1,16128,32`<br>`6,4`<br>`6`<br>*…共 30 种* |
| 6 | `aclnnInplaceCopy_SliceAiCore_Slice` | Slice | 9870 | 2.05% | `12,8192; 2; 2`<br>`8,8192; 2; 2`<br>`4,8192; 2; 2`<br>*…共 35 种* | `12,2048`<br>`16140,32`<br>`8,2048`<br>*…共 40 种* |
| 7 | `aclnnInplaceCopy_CastAiCore_Cast` | Cast | 9423 | 1.96% | `1`<br>`8`<br>`24`<br>*…共 43 种* | `1`<br>`8`<br>`24`<br>*…共 43 种* |
| 8 | `FusedInferAttentionScore` | FusedInferAttentionScore | 7615 | 1.58% | `24,16,256; 16038,128,512; 16038,128,512; ∅; 2048,2048; 6; 6; ∅; ∅; ∅; ∅; ∅; ∅; ∅; 6,1062; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅`<br>`8,16,256; 16038,128,512; 16038,128,512; ∅; 2048,2048; 8; 8; ∅; ∅; ∅; ∅; ∅; ∅; ∅; 8,1062; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅`<br>`16128,16,256; 16038,128,512; 16038,128,512; ∅; 2048,2048; 1; 1; ∅; ∅; ∅; ∅; ∅; ∅; ∅; 1,1062; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅`<br>*…共 13 种* | `24,16,256; ∅`<br>`8,16,256; ∅`<br>`16128,16,256; ∅`<br>*…共 10 种* |
| 9 | `DynamicMxQuant` | DynamicMxQuant | 7497 | 1.56% | `16140,2048`<br>`16136,2048`<br>`16132,2048`<br>*…共 39 种* | `16140,2048; 16140,32,2`<br>`16136,2048; 16136,32,2`<br>`16132,2048; 16132,32,2`<br>*…共 39 种* |
| 10 | `split_qkv_rmsnorm_mrope_kernel` | split_qkv_rmsnorm_mrope_kernel | 7098 | 1.48% | `N/A`<br>`16140,9216; 256; 256; 3,16140,64`<br>`16136,9216; 256; 256; 3,16136,64`<br>*…共 14 种* | `N/A`<br>`16140,4096`<br>`16136,4096`<br>*…共 14 种* |
| 11 | `aclnnInplaceFillScalar_FillAiCore_Fill` | Fill | 6653 | 1.38% | `1; ∅`<br>`2; ∅` | `1`<br>`6`<br>`9`<br>*…共 13 种* |
| 12 | `aclnnAdds_AddAiCore_Add` | Add | 5838 | 1.21% | `2048; ∅`<br>`256; ∅`<br>`6; ∅`<br>*…共 7 种* | `2048`<br>`256`<br>`6`<br>*…共 7 种* |
| 13 | `aclnnInplaceCopy_TensorMoveAiCore_TensorMove` | TensorMove | 5088 | 1.06% | `16128,16,256`<br>`16140,32,128`<br>`66109440`<br>*…共 55 种* | `16128,16,256`<br>`16140,32,128`<br>`66109440`<br>*…共 55 种* |
| 14 | `aclnnChunkGatedDeltaRuleFwd_TransposeAiCore_Transpose` | Transpose | 4410 | 0.92% | `1,16128,32; 3`<br>`1,32,16128; 3`<br>`1,15872,32; 3`<br>*…共 8 种* | `1,32,16128`<br>`1,16128,32`<br>`1,32,15872`<br>*…共 8 种* |
| 15 | `aclnnIndex_IndexAiCore_Index` | Index | 4361 | 0.91% | `24; 1; 1; 24`<br>`16384; 1; 1; 6`<br>`15; 1; 1; 6`<br>*…共 88 种* | `6`<br>`24`<br>`6,2048`<br>*…共 50 种* |
| 16 | `aclnnMatmul_MatMulV3Common_MatMulV3` | MatMulV3 | 4193 | 0.87% | `8,2048; 248320,2048`<br>`6,2048; 248320,2048`<br>`16140,2048; 1,2048`<br>*…共 30 种* | `8,248320`<br>`6,248320`<br>`16140,1`<br>*…共 30 种* |
| 17 | `aclnnSub_SubAiCore_Sub` | Sub | 3558 | 0.74% | `6; 6`<br>`4; 4`<br>`3; 3`<br>*…共 6 种* | `6`<br>`4`<br>`3`<br>*…共 6 种* |
| 18 | `aclnnAddRmsNorm_AddRmsNorm_AddRmsNorm` | AddRmsNorm | 3528 | 0.73% | `16140,2048; 16140,2048; 2048`<br>`16136,2048; 16136,2048; 2048`<br>`16132,2048; 16132,2048; 2048`<br>*…共 13 种* | `16140,2048; 16140,1; 16140,2048`<br>`16136,2048; 16136,1; 16136,2048`<br>`16132,2048; 16132,1; 16132,2048`<br>*…共 13 种* |
| 19 | `aclnnMatmulWeightNz_MatMulV3Common_MatMulV3` | MatMulV3 | 3528 | 0.73% | `16140,2048; 128,16,16,16`<br>`16136,2048; 128,16,16,16`<br>`16140,2048; 128,4,16,16`<br>*…共 39 种* | `16140,256`<br>`16136,256`<br>`16140,64`<br>*…共 39 种* |
| 20 | `aclnnArange_ArangeAiCore_Range` | Range | 3131 | 0.65% | `∅; ∅; ∅` | `4`<br>`24`<br>`16`<br>*…共 6 种* |
| 21 | `aclnnIndexSelect_SliceAiCore_Slice` | Slice | 2961 | 0.62% | `16140,12288; 2; 2`<br>`16136,12288; 2; 2`<br>`16132,12288; 2; 2`<br>*…共 16 种* | `16140,8192`<br>`16136,8192`<br>`16132,8192`<br>*…共 16 种* |
| 22 | `CausalConv1d` | CausalConv1d | 2880 | 0.60% | `16128,8192; 4,8192; ∅; 1782,6,8192; 2; 1; 1; ∅; ∅; ∅; ∅; ∅`<br>`12,8192; 4,8192; ∅; 1782,6,8192; 4; 3; ∅; 3; ∅; ∅; ∅; ∅`<br>`8,8192; 4,8192; ∅; 1782,6,8192; 3; 2; ∅; 2; ∅; ∅; ∅; ∅`<br>*…共 10 种* | `64,16128,128`<br>`12,8192`<br>`8,8192`<br>*…共 9 种* |
| 23 | `aclnnInplaceIndexCopy_IndexPutV2_IndexPutV2` | IndexPutV2 | 2820 | 0.59% | `1,16140,32,128; 1,12,32,128; 4; 4; 12`<br>`1,16140,32,128; 1,16128,32,128; 4; 4; 16128`<br>`1,16136,32,128; 1,8,32,128; 4; 4; 8`<br>*…共 22 种* | `1,16140,32,128`<br>`1,16136,32,128`<br>`1,16132,32,128`<br>*…共 11 种* |
| 24 | `aclnnMul_MulAiCore_Mul` | Mul | 2548 | 0.53% | `16140; 33054720`<br>`16136; 33046528`<br>`16132; 33038336`<br>*…共 26 种* | `16140,2048`<br>`16136,2048`<br>`16132,2048`<br>*…共 26 种* |
| 25 | `aclnnSigmoid_SigmoidAiCore_Sigmoid` | Sigmoid | 2548 | 0.53% | `16140,1`<br>`16136,1`<br>`16132,1`<br>*…共 26 种* | `16140,1`<br>`16136,1`<br>`16132,1`<br>*…共 26 种* |
| 26 | `aclnnCumsum_CumsumAiCore_Cumsum` | Cumsum | 2291 | 0.48% | `256; 1`<br>`1; 1`<br>`2; 1`<br>*…共 6 种* | `256`<br>`1`<br>`2`<br>*…共 6 种* |
| 27 | `aclnnInplaceCopy_BroadcastToAiCore_BroadcastTo` | BroadcastTo | 2184 | 0.45% | `1; 1` | `8`<br>`24`<br>`4`<br>*…共 18 种* |
| 28 | `aclnnSubs_SubAiCore_Sub` | Sub | 2182 | 0.45% | `6; ∅`<br>`7; ∅`<br>`4; ∅`<br>*…共 6 种* | `6`<br>`7`<br>`4`<br>*…共 6 种* |
| 29 | `aclnnEmbedding_EmbeddingAiCore_Embedding` | Embedding | 2086 | 0.43% | `248320,2048; 8`<br>`248320,2048; 24`<br>`248320,2048; 4`<br>*…共 6 种* | `8,2048`<br>`24,2048`<br>`4,2048`<br>*…共 6 种* |
| 30 | `SwiGlu` | SwiGlu | 2009 | 0.42% | `16140,1024`<br>`16136,1024`<br>`16132,1024`<br>*…共 13 种* | `16140,512`<br>`16136,512`<br>`16132,512`<br>*…共 13 种* |
| 31 | `aclnnDiv_RealDivAiCore_RealDiv` | RealDiv | 2009 | 0.42% | `129120; 16140`<br>`129088; 16136`<br>`129056; 16132`<br>*…共 13 种* | `16140,8`<br>`16136,8`<br>`16132,8`<br>*…共 13 种* |
| 32 | `aclnnForeachAddListV2_ForeachAddListV2_ForeachAddList` | ForeachAddList | 2009 | 0.42% | `16140,2048; 16140,2048; ∅`<br>`16136,2048; 16136,2048; ∅`<br>`16132,2048; 16132,2048; ∅`<br>*…共 13 种* | `16140,2048`<br>`16136,2048`<br>`16132,2048`<br>*…共 13 种* |
| 33 | `aclnnGroupedMatmulSwigluQuantWeightNzV2_GroupedMatmulSwigluQuantV2_GroupedMatmulSwigluQuantV2` | GroupedMatmulSwigluQuantV2 | 2009 | 0.42% | `129120,2048; 129120,32,2; 256; 256,32,128,16,32; 256,32,1024,2; ∅`<br>`129088,2048; 129088,32,2; 256; 256,32,128,16,32; 256,32,1024,2; ∅`<br>`129056,2048; 129056,32,2; 256; 256,32,128,16,32; 256,32,1024,2; ∅`<br>*…共 13 种* | `129120,512; 129120,8,2`<br>`129088,512; 129088,8,2`<br>`129056,512; 129056,8,2`<br>*…共 13 种* |
| 34 | `aclnnGroupedMatmulWeightNz_GroupedMatmul_GroupedMatmul` | GroupedMatmul | 2009 | 0.42% | `129120,512; 256,64,32,16,32; ∅; 256,8,2048,2; ∅; ∅; ∅; 256; 129120,8,2`<br>`129088,512; 256,64,32,16,32; ∅; 256,8,2048,2; ∅; ∅; ∅; 256; 129088,8,2`<br>`129056,512; 256,64,32,16,32; ∅; 256,8,2048,2; ∅; ∅; ∅; 256; 129056,8,2`<br>*…共 13 种* | `129120,2048`<br>`129088,2048`<br>`129056,2048`<br>*…共 13 种* |
| 35 | `aclnnMoeGatingTopK_MoeGatingTopK_MoeGatingTopK` | MoeGatingTopK | 2009 | 0.42% | `16140,256`<br>`16136,256`<br>`16132,256`<br>*…共 13 种* | `16140,8; 16140,8; 16140,256`<br>`16136,8; 16136,8; 16136,256`<br>`16132,8; 16132,8; 16132,256`<br>*…共 13 种* |
| 36 | `aclnnMoeInitRoutingV3_MoeInitRoutingV3_MoeInitRoutingV3` | MoeInitRoutingV3 | 2009 | 0.42% | `16140,2048; 16140,8`<br>`16136,2048; 16136,8`<br>`16132,2048; 16132,8`<br>*…共 13 种* | `129120,2048; 129120; 256; 129120,64`<br>`129088,2048; 129088; 256; 129088,64`<br>`129056,2048; 129056; 256; 129056,64`<br>*…共 13 种* |
| 37 | `aclnnMoeTokenUnpermute_MoeFinalizeRoutingV2_MoeFinalizeRoutingV2` | MoeFinalizeRoutingV2 | 2009 | 0.42% | `129120,2048; 129120; 16140,8`<br>`129088,2048; 129088; 16136,8`<br>`129056,2048; 129056; 16132,8`<br>*…共 13 种* | `16140,2048`<br>`16136,2048`<br>`16132,2048`<br>*…共 13 种* |
| 38 | `aclnnReduceSum_ReduceSumOpAiCore_ReduceSum` | ReduceSum | 2009 | 0.42% | `16140,8; 1`<br>`16136,8; 1`<br>`16132,8; 1`<br>*…共 13 种* | `16140,1`<br>`16136,1`<br>`16132,1`<br>*…共 13 种* |
| 39 | `aclnnInplaceZero_ZerosLikeAiCore_ZerosLike` | ZerosLike | 1780 | 0.37% | `16140,32,128`<br>`16136,32,128`<br>`16132,32,128`<br>*…共 20 种* | `16140,32,128`<br>`16136,32,128`<br>`16132,32,128`<br>*…共 20 种* |
| 40 | `_compute_slot_mappings_kernel` | _compute_slot_mappings_kernel | 1638 | 0.34% | `N/A`<br>`6; 7; 24; 4; 4`<br>`4; 5; 16140; 4; 4`<br>*…共 22 种* | `N/A` |
| 41 | `aclnnAdd_AddAiCore_Add` | Add | 1638 | 0.34% | `6; 4`<br>`4; 4`<br>`5; 4`<br>*…共 5 种* | `6,4`<br>`4,4`<br>`5,4`<br>*…共 5 种* |
| 42 | `aclnnArgMax_ArgMaxV2AiCore_ArgMaxV2` | ArgMaxV2 | 1638 | 0.34% | `8,248320; ∅`<br>`6,248320; ∅`<br>`4,248320; ∅`<br>*…共 6 种* | `8`<br>`6`<br>`4`<br>*…共 6 种* |
| 43 | `aclnnClamp_ClipByValueV2AiCore_ClipByValueV2` | ClipByValueV2 | 1638 | 0.34% | `6; ∅; ∅`<br>`4; ∅; ∅`<br>`5; ∅; ∅`<br>*…共 5 种* | `6`<br>`4`<br>`5`<br>*…共 5 种* |
| 44 | `aclnnFloorDivides_FloorDivAiCore_FloorDiv` | FloorDiv | 1638 | 0.34% | `6; ∅`<br>`4; ∅`<br>`5; ∅`<br>*…共 5 种* | `6`<br>`4`<br>`5`<br>*…共 5 种* |
| 45 | `aclnnGather_GatherElements_GatherElements` | GatherElements | 1638 | 0.34% | `6,121; 6,4`<br>`4,121; 4,4`<br>`3,121; 3,4`<br>*…共 6 种* | `6,4`<br>`4,4`<br>`5,4`<br>*…共 5 种* |
| 46 | `_gather_ssm_states_kernel` | _gather_ssm_states_kernel | 1470 | 0.31% | `1782,32,128,128; 1; 1`<br>`1782,32,128,128; 2; 2` | `1,32,128,128`<br>`2,32,128,128` |
| 47 | `_scatter_ssm_states_kernel` | _scatter_ssm_states_kernel | 1470 | 0.31% | `1; 1,32,128,128`<br>`2; 2,32,128,128` | `1782,32,128,128` |
| 48 | `aclnnChunkGatedDeltaRuleFwd_CastAiCore_Cast` | Cast | 1470 | 0.31% | `1,16128,32`<br>`1,15872,32`<br>`1,12672,32`<br>*…共 4 种* | `1,16128,32`<br>`1,15872,32`<br>`1,12672,32`<br>*…共 4 种* |
| 49 | `aclnnChunkGatedDeltaRuleFwd_ChunkFwdH_ChunkFwdH` | ChunkFwdH | 1470 | 0.31% | `1,16,16128,128; 1,32,16128,128; 1,32,16128,128; 1,32,16128; 1,32,128,128; 2; 504`<br>`1,16,16128,128; 1,32,16128,128; 1,32,16128,128; 1,32,16128; 2,32,128,128; 3; 504`<br>`1,16,15872,128; 1,32,15872,128; 1,32,15872,128; 1,32,15872; 2,32,128,128; 3; 496`<br>*…共 5 种* | `1,252,32,128,128; 1,32,16128,128; 524288`<br>`1,252,32,128,128; 1,32,16128,128; 1048576`<br>`1,248,32,128,128; 1,32,15872,128; 1048576`<br>*…共 5 种* |
| 50 | `aclnnChunkGatedDeltaRuleFwd_ChunkFwdO_ChunkFwdO` | ChunkFwdO | 1470 | 0.31% | `1,16,16128,128; 1,16,16128,128; 1,32,16128,128; 1,252,32,128,128; 1,32,16128; 2; 504`<br>`1,16,16128,128; 1,16,16128,128; 1,32,16128,128; 1,252,32,128,128; 1,32,16128; 3; 504`<br>`1,16,15872,128; 1,16,15872,128; 1,32,15872,128; 1,248,32,128,128; 1,32,15872; 3; 496`<br>*…共 5 种* | `66060288`<br>`65011712`<br>`51904512`<br>*…共 4 种* |
| 51 | `aclnnChunkGatedDeltaRuleFwd_ChunkGatedDeltaRuleFwdPrepare_ChunkGatedDeltaRuleFwdPrepare` | ChunkGatedDeltaRuleFwdPrepare | 1470 | 0.31% | `1,16,16128,128; 1,16,16128,128; 1,32,16128,128; 1,32,16128; 1,32,16128; 2; 504`<br>`1,16,16128,128; 1,16,16128,128; 1,32,16128,128; 1,32,16128; 1,32,16128; 3; 504`<br>`1,16,15872,128; 1,16,15872,128; 1,32,15872,128; 1,32,15872; 1,32,15872; 3; 496`<br>*…共 5 种* | `1,32,16128; 1,32,16128,128; 1,32,16128,128; 1,32,16128,64; 1,16,16128,128; 1,16,16128,128; 1,16,16128; 1,16,16128; 1,32,16128`<br>`1,32,15872; 1,32,15872,128; 1,32,15872,128; 1,32,15872,64; 1,16,15872,128; 1,16,15872,128; 1,16,15872; 1,16,15872; 1,32,15872`<br>`1,32,12672; 1,32,12672,128; 1,32,12672,128; 1,32,12672,64; 1,16,12672,128; 1,16,12672,128; 1,16,12672; 1,16,12672; 1,32,12672`<br>*…共 4 种* |
| 52 | `aclnnRecurrentGatedDeltaRule_RecurrentGatedDeltaRule_RecurrentGatedDeltaRule` | RecurrentGatedDeltaRule | 1410 | 0.29% | `12,16,128; 12,16,128; 12,32,128; 12,32; 1782,32,128,128; 4; 12; 12,32; 3`<br>`8,16,128; 8,16,128; 8,32,128; 8,32; 1782,32,128,128; 3; 8; 8,32; 2`<br>`4,16,128; 4,16,128; 4,32,128; 4,32; 1782,32,128,128; 2; 4; 4,32; 1`<br>*…共 5 种* | `12,32,128; 1782,32,128,128`<br>`8,32,128; 1782,32,128,128`<br>`4,32,128; 1782,32,128,128`<br>*…共 5 种* |
| 53 | `_update_draft_inputs_kernel` | _update_draft_inputs_kernel | 1092 | 0.23% | `N/A` | `N/A` |
| 54 | `_prepare_prefill_inputs_kernel` | _prepare_prefill_inputs_kernel | 595 | 0.12% | `N/A`<br>`4; 5; 15,135168`<br>`3; 4; 15,135168`<br>*…共 6 种* | `15; 16384; 16384; 17; 15`<br>`16384; 1,15` |
| 55 | `_bias_kernel` | _bias_kernel | 546 | 0.11% | `24,248320; 24; 15; 15,1024`<br>`13,248320; 13; 15; 15,1024`<br>`16,248320; 16; 15; 15,1024`<br>*…共 14 种* | `24,248320`<br>`13,248320`<br>`16,248320`<br>*…共 14 种* |
| 56 | `_combine_sampled_and_draft_tokens_kernel` | _combine_sampled_and_draft_tokens_kernel | 546 | 0.11% | `6; 15,1; 7; 6`<br>`4; 15,1; 5; 4`<br>`3; 15,1; 4; 3`<br>*…共 6 种* | `16384` |
| 57 | `_gather_block_tables_kernel` | _gather_block_tables_kernel | 546 | 0.11% | `6; 4; 4; 4`<br>`4; 4; 4; 4`<br>`5; 4; 4; 4`<br>*…共 5 种* | `4` |
| 58 | `_get_num_sampled_and_rejected_kernel` | _get_num_sampled_and_rejected_kernel | 546 | 0.11% | `6; 6; 7`<br>`4; 4; 5`<br>`3; 3; 4`<br>*…共 6 种* | `6; 6`<br>`4; 4`<br>`5; 5`<br>*…共 5 种* |
| 59 | `_post_update_kernel` | _post_update_kernel | 546 | 0.11% | `6; 15; 15,248320`<br>`4; 15; 15,248320`<br>`5; 15; 15,248320`<br>*…共 5 种* | `15; 15,1` |
| 60 | `_prepare_decode_inputs_kernel` | _prepare_decode_inputs_kernel | 546 | 0.11% | `6; 6; 6; 16384`<br>`4; 4; 4; 16384`<br>`3; 3; 3; 16384`<br>*…共 6 种* | `16384` |
| 61 | `_prepare_pos_seq_lens_kernel` | _prepare_pos_seq_lens_kernel | 546 | 0.11% | `6; 7; 15`<br>`4; 5; 15`<br>`3; 4; 15`<br>*…共 6 种* | `16384; 15` |
| 62 | `_prepare_rope_positions_kernel` | _prepare_rope_positions_kernel | 546 | 0.11% | `45,135168; 15; 6; 7`<br>`45,135168; 15; 4; 5`<br>`45,135168; 15; 3; 4`<br>*…共 6 种* | `3,16385` |
| 63 | `_scatter_num_accepted_kernel` | _scatter_num_accepted_kernel | 546 | 0.11% | `6; 6`<br>`4; 4`<br>`5; 5`<br>*…共 5 种* | `15` |
| 64 | `aclnnIndexPutImpl_IndexPutV2_IndexPutV2` | IndexPutV2 | 546 | 0.11% | `15,3; 6,3; 2; 2; 6`<br>`15,3; 4,3; 2; 2; 4`<br>`15,3; 5,3; 2; 2; 5`<br>*…共 5 种* | `15,3` |
| 65 | `aclnnInplaceCopy_ViewCopyAiCore_ViewCopy` | ViewCopy | 546 | 0.11% | `45; 1; 1; 1; 6; 1; 1; 1`<br>`45; 1; 1; 1; 4; 1; 1; 1`<br>`45; 1; 1; 1; 3; 1; 1; 1`<br>*…共 5 种* | `45` |
| 66 | `postprocess_mamba_fused_kernel` | postprocess_mamba_fused_kernel | 546 | 0.11% | `15; 15; 15; 3; 60` | `N/A` |
| 67 | `precopy_mamba_align_fused_kernel` | precopy_mamba_align_fused_kernel | 546 | 0.11% | `15; 15; 15; 3; 60` | `N/A` |
| 68 | `preprocess_mamba_align_fused_kernel` | preprocess_mamba_align_fused_kernel | 546 | 0.11% | `6; 15; 15; 7`<br>`4; 15; 15; 5`<br>`3; 15; 15; 4`<br>*…共 6 种* | `15` |
| 69 | `_categorical_finalize_kernel` | _categorical_finalize_kernel | 544 | 0.11% | `6,243; 6,243; 6,243`<br>`4,243; 4,243; 4,243`<br>`5,243; 5,243; 5,243`<br>*…共 5 种* | `6,4; 6`<br>`4,4; 4`<br>`5,4; 5`<br>*…共 5 种* |
| 70 | `_compute_local_logits_stats_kernel` | _compute_local_logits_stats_kernel | 544 | 0.11% | `24,31; 24,31`<br>`13,31; 13,31`<br>`16,31; 16,31`<br>*…共 13 种* | `24,31; 24,31; 24,31`<br>`13,31; 13,31; 13,31`<br>`16,31; 16,31; 16,31`<br>*…共 13 种* |
| 71 | `_expand_idx_mapping_kernel` | _expand_idx_mapping_kernel | 544 | 0.11% | `6; 7`<br>`4; 5`<br>`5; 6`<br>*…共 5 种* | `24; 24`<br>`13; 13`<br>`16; 16`<br>*…共 13 种* |
| 72 | `_probabilistic_rejection_kernel` | _probabilistic_rejection_kernel | 544 | 0.11% | `24,248320`<br>`13,248320`<br>`16,248320`<br>*…共 13 种* | `6,4; 6; 6; 6`<br>`4,4; 4; 4; 4`<br>`5,4; 5; 5; 5`<br>*…共 5 种* |
| 73 | `_resample_kernel` | _resample_kernel | 544 | 0.11% | `24,248320; 6`<br>`13,248320; 4`<br>`16,248320; 4`<br>*…共 13 种* | `6,243; 6,243; 6,243`<br>`4,243; 4,243; 4,243`<br>`5,243; 5,243; 5,243`<br>*…共 5 种* |
| 74 | `aclnnScatterPaKvCache_ScatterPaKvCache_ScatterPaKvCache` | ScatterPaKvCache | 539 | 0.11% | `8263680; 1648623616; 16140; 8263680; 1648558080`<br>`8263680; 3841458176; 16140; 8263680; 3841392640`<br>`8263680; 1739325440; 16140; 8263680; 1739259904`<br>*…共 143 种* | `1648623616; 1648558080`<br>`3841458176; 3841392640`<br>`1739325440; 1739259904`<br>*…共 11 种* |
| 75 | `aclnnAddRmsNormDynamicMxQuant_AddRmsNormDynamicMxQuant_AddRmsNormDynamicMxQuant` | AddRmsNormDynamicMxQuant | 490 | 0.10% | `16140,2048; 16140,2048; 2048`<br>`16136,2048; 16136,2048; 2048`<br>`16132,2048; 16132,2048; 2048`<br>*…共 13 种* | `16140,2048; 16140,2048; 16140,32,2; ∅`<br>`16136,2048; 16136,2048; 16136,32,2; ∅`<br>`16132,2048; 16132,2048; 16132,32,2; ∅`<br>*…共 13 种* |
| 76 | `aclnnIndex_SliceAiCore_Slice` | Slice | 490 | 0.10% | `3,16385; 2; 2` | `3,16140`<br>`3,16136`<br>`3,16132`<br>*…共 13 种* |
| 77 | `aclnnRepeatInterleave_CastAiCore_Cast` | Cast | 282 | 0.06% | `4`<br>`16140`<br>`3`<br>*…共 16 种* | `4`<br>`16140`<br>`3`<br>*…共 16 种* |
| 78 | `RmsNorm` | RmsNorm | 147 | 0.03% | `16140,2048; 2048`<br>`16136,2048; 2048`<br>`16132,2048; 2048`<br>*…共 13 种* | `16140,2048; 16140,1`<br>`16136,2048; 16136,1`<br>`16132,2048; 16132,1`<br>*…共 13 种* |
| 79 | `aclnnGtScalar_GreaterAiCore_Greater` | Greater | 147 | 0.03% | `4; ∅`<br>`3; ∅`<br>`6; ∅`<br>*…共 5 种* | `4`<br>`3`<br>`6`<br>*…共 5 种* |
| 80 | `aclnnRepeatInterleave_RepeatInterleave_RepeatInterleave` | RepeatInterleave | 141 | 0.03% | `4; 4`<br>`3; 3`<br>`6; 6`<br>*…共 5 种* | `16140`<br>`16136`<br>`16132`<br>*…共 11 种* |
| 81 | `aclnnSort_SortAiCoreForDavid_Sort` | Sort | 141 | 0.03% | `16140`<br>`16136`<br>`16132`<br>*…共 11 种* | `16140; 16140`<br>`16136; 16136`<br>`16132; 16132`<br>*…共 11 种* |
| 82 | `_zero_kv_blocks_kernel` | _zero_kv_blocks_kernel | 120 | 0.02% | `99; 99; 99; 14`<br>`99; 99; 99; 1`<br>`99; 99; 99; 15`<br>*…共 5 种* | `99` |
| 83 | `aclnnEmbedding_GatherV2AiCore_GatherV2` | GatherV2 | 98 | 0.02% | `248320,2048; 16140; 1`<br>`248320,2048; 16136; 1`<br>`248320,2048; 16132; 1`<br>*…共 13 种* | `16140,2048`<br>`16136,2048`<br>`16132,2048`<br>*…共 13 种* |
| 84 | `_apply_write_kernel` | _apply_write_kernel | 97 | 0.02% | `4; 4; 4; 4`<br>`1; 1; 1; 1`<br>`4; 4; 3; 3`<br>*…共 9 种* | `4`<br>`15`<br>`15,135168`<br>*…共 5 种* |
| 85 | `aclnnContiguous_SliceAiCore_Slice` | Slice | 60 | 0.01% | `16128,12288; 2; 2`<br>`15872,12288; 2; 2` | `16128,8192`<br>`15872,8192` |
| 86 | `aclnnCat_ConcatD_ConcatD` | ConcatD | 49 | 0.01% | `16140,2048; 16140,2048`<br>`16136,2048; 16136,2048`<br>`16132,2048; 16132,2048`<br>*…共 13 种* | `16140,4096`<br>`16136,4096`<br>`16132,4096`<br>*…共 13 种* |
| 87 | `aclnnIndex_BroadcastToAiCore_BroadcastTo` | BroadcastTo | 49 | 0.01% | `1,16140; 2`<br>`1,16136; 2`<br>`1,16132; 2`<br>*…共 13 种* | `3,16140`<br>`3,16136`<br>`3,16132`<br>*…共 13 种* |
| 88 | `aclnnRmsNormDynamicMxQuant_RmsNormDynamicMxQuant_RmsNormDynamicMxQuant` | RmsNormDynamicMxQuant | 49 | 0.01% | `16140,2048; 2048`<br>`16136,2048; 2048`<br>`16132,2048; 2048`<br>*…共 13 种* | `16140,2048; 16140,32,2; ∅`<br>`16136,2048; 16136,32,2; ∅`<br>`16132,2048; 16132,32,2; ∅`<br>*…共 13 种* |
| 89 | `_categorical_prepare_mass_kernel` | _categorical_prepare_mass_kernel | 2 | 0.00% | `2,248320` | `2,31; 2,31; 2,31; 2,31,8` |
| 90 | `_categorical_sample_kernel` | _categorical_sample_kernel | 2 | 0.00% | `2,31; 2,31; 2,31; 2,31,8` | `2` |
