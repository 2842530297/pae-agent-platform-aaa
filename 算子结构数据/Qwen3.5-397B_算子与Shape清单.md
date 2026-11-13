# Qwen3.5-397B 算子与 Shape 清单

- 数据来源：`kernel_details.csv`（dp0_pp0_tp0_dcp0_ep0_rank0_15481_20261110004718014_ascend_pt）
- 数据规模：27426 条 kernel 记录，86 个算子，1019 个「算子 × Shape」组合
- 通信算子：2340 个带独立序号后缀的 `hcom_*` 名已归并到无后缀形式
- 场景：Prefill 节点 p0、TP=4 的 rank0、Ascend、vLLM-Ascend、w4a4-mxfp4
- 模型：Qwen3.5-397B-A17B（MoE，512 专家选 10）；hidden=4096、GDN 线性注意力 + M-RoPE 全注意力
- Shape 表示：`a,b,c` 为一个 tensor 的维度，多个入参用 `;` 分隔，`∅` 为空/可选入参，`N/A` 为未采集
- 每格最多列 3 种高频 Shape

| # | 算子名称 | Type | 调用次数 | 占比 | 输入 Shape | 输出 Shape |
|---:|---|---|---:|---:|---|---|
| 1 | `DynamicMxQuant` | DynamicMxQuant | 1980 | 7.22% | `1728,4096`<br>`67,4096`<br>`4896,4096`<br>*…共 24 种* | `1728,4096; 1728,64,2`<br>`67,4096; 67,64,2`<br>`4896,4096; 4896,64,2`<br>*…共 24 种* |
| 2 | `aclnnInplaceCopy_TensorMoveAiCore_TensorMove` | TensorMove | 1950 | 7.11% | `1728,4096`<br>`4896,4096`<br>`67,4096`<br>*…共 24 种* | `1728,4096`<br>`4896,4096`<br>`67,4096`<br>*…共 24 种* |
| 3 | `HcclLaunchAicpuKernel` | HcclLaunchAicpuKernel | 1369 | 4.99% | `N/A` | `N/A` |
| 4 | `aclnnCat_ConcatD_ConcatD` | ConcatD | 1146 | 4.18% | `1728,512; 1728,512; 1728,512; 1728,512`<br>`67,512; 67,512; 67,512; 67,512`<br>`4896,512; 4896,512; 4896,512; 4896,512`<br>*…共 34 种* | `6912,512`<br>`268,512`<br>`19584,512`<br>*…共 34 种* |
| 5 | `aclnnAdds_AddAiCore_Add` | Add | 1072 | 3.91% | `4096; ∅`<br>`256; ∅`<br>`3; ∅`<br>*…共 16 种* | `4096`<br>`256`<br>`3,1`<br>*…共 16 种* |
| 6 | `aclnnInplaceCopy_SliceAiCore_Slice` | Slice | 1002 | 3.65% | `6912,32; 2; 2`<br>`268,32; 2; 2`<br>`19584,32; 2; 2`<br>*…共 22 种* | `6912,16`<br>`268,16`<br>`19584,16`<br>*…共 22 种* |
| 7 | `AivKernel` | hcom_allGather_ | 971 | 3.54% | `N/A` | `N/A` |
| 8 | `aclnnMatmul_MatMulV3Common_MatMulV3` | MatMulV3 | 960 | 3.50% | `1728,4096; 512,4096`<br>`1728,4096; 1,4096`<br>`67,4096; 512,4096`<br>*…共 51 种* | `1728,512`<br>`1728,1`<br>`67,512`<br>*…共 51 种* |
| 9 | `aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3` | QuantBatchMatmulV3 | 900 | 3.28% | `6912,4096; 160,256,16,32; 64,5120,2; 6912,64,2`<br>`6912,4096; 1,256,16,32; 64,32,2; 6912,64,2`<br>`6912,2048; 128,128,16,32; 32,4096,2; 6912,32,2`<br>*…共 24 种* | `6912,5120`<br>`6912,32`<br>`6912,4096`<br>*…共 24 种* |
| 10 | `aclnnMul_MulAiCore_Mul` | Mul | 888 | 3.24% | `6912,10; 6912,10`<br>`1728; 7077888`<br>`268,10; 268,10`<br>*…共 33 种* | `6912,10`<br>`1728,4096`<br>`268,10`<br>*…共 33 种* |
| 11 | `hcom_allGather_AicpuKernel` | hcom_allGather_AicpuKernel | 857 | 3.12% | `N/A` | `N/A` |
| 12 | `aclnnChunkGatedDeltaRuleFwd_TransposeAiCore_Transpose` | Transpose | 810 | 2.95% | `1,6912,16; 3`<br>`1,265,16; 3`<br>`1,19584,16; 3`<br>*…共 12 种* | `1,16,6912`<br>`1,16,265`<br>`1,16,19584`<br>*…共 12 种* |
| 13 | `aclnnAddRmsNorm_AddRmsNorm_AddRmsNorm` | AddRmsNorm | 756 | 2.76% | `1728,4096; 1728,4096; 4096`<br>`67,4096; 67,4096; 4096`<br>`4896,4096; 4896,4096; 4096`<br>*…共 6 种* | `1728,4096; 1728,1; 1728,4096`<br>`67,4096; 67,1; 67,4096`<br>`4896,4096; 4896,1; 4896,4096`<br>*…共 6 种* |
| 14 | `aclnnQuantMatmulV5_QuantBatchMatmulV3_QuantBatchMatmulV3` | QuantBatchMatmulV3 | 720 | 2.63% | `1728,4096; 2048,4096; 2048,64,2; 1728,64,2`<br>`1728,1024; 4096,1024; 4096,16,2; 1728,16,2`<br>`67,4096; 2048,4096; 2048,64,2; 67,64,2`<br>*…共 12 种* | `1728,2048`<br>`1728,4096`<br>`67,2048`<br>*…共 12 种* |
| 15 | `hcom_allGather_` | hcom_allGather_ | 703 | 2.56% | `N/A` | `N/A` |
| 16 | `aclnnInplaceZero_ZerosLikeAiCore_ZerosLike` | ZerosLike | 690 | 2.52% | `4,1728,4096`<br>`4,67,4096`<br>`4,4896,4096`<br>*…共 20 种* | `4,1728,4096`<br>`4,67,4096`<br>`4,4896,4096`<br>*…共 20 种* |
| 17 | `aclnnIndex_IndexAiCore_Index` | Index | 546 | 1.99% | `512; 1; 2; 6912,10`<br>`512; 1; 2; 268,10`<br>`512; 1; 2; 19584,10`<br>*…共 43 种* | `6912,10`<br>`268,10`<br>`19584,10`<br>*…共 43 种* |
| 18 | `hcom_reduceScatter_AicpuKernel` | hcom_reduceScatter_AicpuKernel | 504 | 1.84% | `N/A` | `N/A` |
| 19 | `aclnnSigmoid_SigmoidAiCore_Sigmoid` | Sigmoid | 486 | 1.77% | `1728,1`<br>`67,1`<br>`4896,1`<br>*…共 16 种* | `1728,1`<br>`67,1`<br>`4896,1`<br>*…共 16 种* |
| 20 | `aclnnMul_CastAiCore_Cast` | Cast | 402 | 1.47% | `6912,10`<br>`268,10`<br>`19584,10`<br>*…共 17 种* | `6912,10`<br>`268,10`<br>`19584,10`<br>*…共 17 种* |
| 21 | `aclnnGroupedMatmulV4_GroupedMatmul_GroupedMatmul` | GroupedMatmul | 396 | 1.44% | `69120,1024; 128,4096,1024; ∅; 128,4096,16,2; ∅; ∅; ∅; 128; 69120,16,2`<br>`2680,1024; 128,4096,1024; ∅; 128,4096,16,2; ∅; ∅; ∅; 128; 2680,16,2`<br>`195840,1024; 128,4096,1024; ∅; 128,4096,16,2; ∅; ∅; ∅; 128; 195840,16,2`<br>*…共 18 种* | `69120,4096`<br>`2680,4096`<br>`195840,4096`<br>*…共 18 种* |
| 22 | `aclnnNeScalar_NotEqualAiCore_NotEqual` | NotEqual | 396 | 1.44% | `6912,10; ∅`<br>`268,10; ∅`<br>`19584,10; ∅`<br>*…共 16 种* | `6912,10`<br>`268,10`<br>`19584,10`<br>*…共 16 种* |
| 23 | `SwiGlu` | SwiGlu | 396 | 1.44% | `1728,2048`<br>`67,2048`<br>`4896,2048`<br>*…共 12 种* | `1728,1024`<br>`67,1024`<br>`4896,1024`<br>*…共 12 种* |
| 24 | `aclnnReduceSum_ReduceSumOpAiCore_ReduceSum` | ReduceSum | 390 | 1.42% | `6912,10; 1`<br>`268,10; 1`<br>`19584,10; 1`<br>*…共 11 种* | `6912,1`<br>`268,1`<br>`19584,1`<br>*…共 11 种* |
| 25 | `aclnnDiv_RealDivAiCore_RealDiv` | RealDiv | 378 | 1.38% | `69120; 6912`<br>`2680; 268`<br>`195840; 19584`<br>*…共 6 种* | `6912,10`<br>`268,10`<br>`19584,10`<br>*…共 6 种* |
| 26 | `aclnnForeachAddListV2_ForeachAddListV2_ForeachAddList` | ForeachAddList | 378 | 1.38% | `1728,4096; 1728,4096; ∅`<br>`67,4096; 67,4096; ∅`<br>`4896,4096; 4896,4096; ∅`<br>*…共 6 种* | `1728,4096`<br>`67,4096`<br>`4896,4096`<br>*…共 6 种* |
| 27 | `aclnnMoeGatingTopK_MoeGatingTopK_MoeGatingTopK` | MoeGatingTopK | 378 | 1.38% | `6912,512`<br>`268,512`<br>`19584,512`<br>*…共 6 种* | `6912,10; 6912,10; 6912,512`<br>`268,10; 268,10; 268,512`<br>`19584,10; 19584,10; 19584,512`<br>*…共 6 种* |
| 28 | `aclnnMoeInitRoutingV3_MoeInitRoutingV3_MoeInitRoutingV3` | MoeInitRoutingV3 | 378 | 1.38% | `6912,4096; 6912,10; 6912,64,2`<br>`268,4096; 268,10; 268,64,2`<br>`19584,4096; 19584,10; 19584,64,2`<br>*…共 12 种* | `69120,4096; 69120; 128; 69120,64,2`<br>`2680,4096; 2680; 128; 2680,64,2`<br>`195840,4096; 195840; 128; 195840,64,2`<br>*…共 12 种* |
| 29 | `aclnnMoeTokenUnpermute_MoeFinalizeRoutingV2_MoeFinalizeRoutingV2` | MoeFinalizeRoutingV2 | 378 | 1.38% | `69120,4096; 69120; 6912,10`<br>`2680,4096; 2680; 268,10`<br>`195840,4096; 195840; 19584,10`<br>*…共 6 种* | `6912,4096`<br>`268,4096`<br>`19584,4096`<br>*…共 6 种* |
| 30 | `aclnnCumsum_CumsumAiCore_Cumsum` | Cumsum | 360 | 1.31% | `128; 1` | `128` |
| 31 | `aclnnGroupedMatmulSwigluQuantV2_GroupedMatmulSwigluQuantV2_GroupedMatmulSwigluQuantV2` | GroupedMatmulSwigluQuantV2 | 360 | 1.31% | `69120,4096; 69120,64,2; 128; 128,2048,4096; 128,2048,64,2; ∅`<br>`2680,4096; 2680,64,2; 128; 128,2048,4096; 128,2048,64,2; ∅`<br>`195840,4096; 195840,64,2; 128; 128,2048,4096; 128,2048,64,2; ∅`<br>*…共 6 种* | `69120,1024; 69120,16,2`<br>`2680,1024; 2680,16,2`<br>`195840,1024; 195840,16,2`<br>*…共 6 种* |
| 32 | `_gather_ssm_states_kernel` | _gather_ssm_states_kernel | 270 | 0.98% | `1076,16,128,128; 1; 1`<br>`1076,16,128,128; 3; 3`<br>`1076,16,128,128; 6; 6`<br>*…共 5 种* | `1,16,128,128`<br>`3,16,128,128`<br>`6,16,128,128`<br>*…共 5 种* |
| 33 | `_layer_norm_fwd_1pass_kernel_npu` | _layer_norm_fwd_1pass_kernel_npu | 270 | 0.98% | `110592,128; 128; 110592,128`<br>`4288,128; 128; 4288,128`<br>`313344,128; 128; 313344,128`<br>*…共 6 种* | `110592,128; 110592`<br>`4288,128; 4288`<br>`313344,128; 313344`<br>*…共 6 种* |
| 34 | `_scatter_ssm_states_kernel` | _scatter_ssm_states_kernel | 270 | 0.98% | `1; 1,16,128,128`<br>`3; 3,16,128,128`<br>`6; 6,16,128,128`<br>*…共 5 种* | `1076,16,128,128`<br>`1076,16,128,128`<br>`1076,16,128,128`<br>*…共 5 种* |
| 35 | `aclnnChunkGatedDeltaRuleFwd_CastAiCore_Cast` | Cast | 270 | 0.98% | `1,6912,16`<br>`1,265,16`<br>`1,19584,16`<br>*…共 6 种* | `1,6912,16`<br>`1,265,16`<br>`1,19584,16`<br>*…共 6 种* |
| 36 | `aclnnChunkGatedDeltaRuleFwd_ChunkFwdH_ChunkFwdH` | ChunkFwdH | 270 | 0.98% | `1,4,6912,128; 1,16,6912,128; 1,16,6912,128; 1,16,6912; 1,16,128,128; 2; 216`<br>`1,4,265,128; 1,16,265,128; 1,16,265,128; 1,16,265; 1,16,128,128; 2; 10`<br>`1,4,19584,128; 1,16,19584,128; 1,16,19584,128; 1,16,19584; 3,16,128,128; 4; 612`<br>*…共 6 种* | `1,108,16,128,128; 1,16,6912,128; 262144`<br>`1,5,16,128,128; 1,16,265,128; 262144`<br>`1,306,16,128,128; 1,16,19584,128; 786432`<br>*…共 6 种* |
| 37 | `aclnnChunkGatedDeltaRuleFwd_ChunkFwdO_ChunkFwdO` | ChunkFwdO | 270 | 0.98% | `1,4,6912,128; 1,4,6912,128; 1,16,6912,128; 1,108,16,128,128; 1,16,6912; 2; 216`<br>`1,4,265,128; 1,4,265,128; 1,16,265,128; 1,5,16,128,128; 1,16,265; 2; 10`<br>`1,4,19584,128; 1,4,19584,128; 1,16,19584,128; 1,306,16,128,128; 1,16,19584; 4; 612`<br>*…共 6 种* | `14155776`<br>`542720`<br>`40108032`<br>*…共 6 种* |
| 38 | `aclnnChunkGatedDeltaRuleFwd_ChunkGatedDeltaRuleFwdPrepare_ChunkGatedDeltaRuleFwdPrepare` | ChunkGatedDeltaRuleFwdPrepare | 270 | 0.98% | `1,4,6912,128; 1,4,6912,128; 1,16,6912,128; 1,16,6912; 1,16,6912; 2; 216`<br>`1,4,265,128; 1,4,265,128; 1,16,265,128; 1,16,265; 1,16,265; 2; 10`<br>`1,4,19584,128; 1,4,19584,128; 1,16,19584,128; 1,16,19584; 1,16,19584; 4; 612`<br>*…共 6 种* | `1,16,6912; 1,16,6912,128; 1,16,6912,128; 1,16,6912,64; 1,4,6912,128; 1,4,6912,128; 1,4,6912; 1,4,6912; 1,16,6912`<br>`1,16,265; 1,16,265,128; 1,16,265,128; 1,16,265,64; 1,4,265,128; 1,4,265,128; 1,4,265; 1,4,265; 1,16,265`<br>`1,16,19584; 1,16,19584,128; 1,16,19584,128; 1,16,19584,64; 1,4,19584,128; 1,4,19584,128; 1,4,19584; 1,4,19584; 1,16,19584`<br>*…共 6 种* |
| 39 | `aclnnContiguous_SliceAiCore_Slice` | Slice | 270 | 0.98% | `6912,5120; 2; 2`<br>`268,5120; 2; 2`<br>`19584,5120; 2; 2`<br>*…共 6 种* | `6912,3072`<br>`265,3072`<br>`19584,3072`<br>*…共 6 种* |
| 40 | `CausalConv1d` | CausalConv1d | 270 | 0.98% | `6912,3072; 4,3072; ∅; 1076,6,3072; 2; 1; 1; ∅; ∅; ∅; ∅; ∅`<br>`265,3072; 4,3072; ∅; 1076,6,3072; 2; 1; 1; ∅; ∅; ∅; ∅; ∅`<br>`19584,3072; 4,3072; ∅; 1076,6,3072; 4; 3; 3; ∅; ∅; ∅; ∅; ∅`<br>*…共 6 种* | `24,6912,128`<br>`24,265,128`<br>`24,19584,128`<br>*…共 6 种* |
| 41 | `fused_gdn_gating_kernel` | fused_gdn_gating_kernel | 270 | 0.98% | `16; 6912,16; 6912,16`<br>`16; 265,16; 265,16`<br>`16; 19584,16; 19584,16`<br>*…共 6 种* | `1,6912,16; 1,6912,16`<br>`1,265,16; 1,265,16`<br>`1,19584,16; 1,19584,16`<br>*…共 6 种* |
| 42 | `hcom_reduceScatter_` | hcom_reduceScatter_ | 252 | 0.92% | `N/A` | `N/A` |
| 43 | `aclnnInplaceCopy_CastAiCore_Cast` | Cast | 132 | 0.48% | `1`<br>`2`<br>`3`<br>*…共 30 种* | `1`<br>`2`<br>`3`<br>*…共 30 种* |
| 44 | `aclnnInplaceFillScalar_FillAiCore_Fill` | Fill | 112 | 0.41% | `1; ∅`<br>`1; ∅`<br>`1; ∅`<br>*…共 28 种* | `1`<br>`20542`<br>`20543`<br>*…共 28 种* |
| 45 | `aclnnIndex_SliceAiCore_Slice` | Slice | 108 | 0.39% | `3,20481; 2; 2`<br>`3,20481; 2; 2`<br>`3,20481; 2; 2`<br>*…共 10 种* | `3,6912`<br>`3,19584`<br>`3,268`<br>*…共 10 种* |
| 46 | `aclnnScatterPaKvCache_ScatterPaKvCache_ScatterPaKvCache` | ScatterPaKvCache | 108 | 0.39% | `1769472; 635060224; 1; 1769472; 635027456`<br>`67840; 635060224; 1; 67840; 635027456`<br>`5013504; 635060224; 3; 5013504; 635027456`<br>*…共 102 种* | `635060224; 635027456`<br>`635060224; 635027456`<br>`635060224; 635027456`<br>*…共 102 种* |
| 47 | `FusedInferAttentionScore` | FusedInferAttentionScore | 108 | 0.39% | `6912,8,256; 6912,1,256; 6912,1,256; ∅; 2048,2048; 1; 1; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅`<br>`265,8,256; 9684,128,256; 9684,128,256; ∅; 2048,2048; 1; 1; ∅; ∅; ∅; ∅; ∅; ∅; ∅; 1,1044; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅`<br>`19584,8,256; 19584,1,256; 19584,1,256; ∅; 2048,2048; 3; 3; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅`<br>*…共 11 种* | `6912,8,256; ∅`<br>`265,8,256; ∅`<br>`19584,8,256; ∅`<br>*…共 11 种* |
| 48 | `split_qkv_rmsnorm_mrope_kernel` | split_qkv_rmsnorm_mrope_kernel | 108 | 0.39% | `6912,4608; 256; 256; 3,6912,64`<br>`19584,4608; 256; 256; 3,19584,64`<br>`268,4608; 256; 256; 3,268,64`<br>*…共 10 种* | `6912,2048`<br>`19584,2048`<br>`268,2048`<br>*…共 10 种* |
| 49 | `aclnnSub_SubAiCore_Sub` | Sub | 66 | 0.24% | `1; 1`<br>`3; 3`<br>`6; 6`<br>*…共 11 种* | `1`<br>`3`<br>`6`<br>*…共 11 种* |
| 50 | `RmsNorm` | RmsNorm | 60 | 0.22% | `6912,4096; 4096`<br>`265,4096; 4096`<br>`19584,4096; 4096`<br>*…共 12 种* | `6912,4096; 6912,1`<br>`265,4096; 265,1`<br>`19584,4096; 19584,1`<br>*…共 12 种* |
| 51 | `aclnnAdd_AddAiCore_Add` | Add | 48 | 0.18% | `1; 4`<br>`1; 1`<br>`3; 4`<br>*…共 27 种* | `1,4`<br>`1`<br>`3,4`<br>*…共 27 种* |
| 52 | `aclnnGeScalar_GreaterEqual_GreaterEqual` | GreaterEqual | 48 | 0.18% | `1; ∅`<br>`3; ∅`<br>`6; ∅`<br>*…共 11 种* | `1`<br>`3`<br>`6`<br>*…共 11 种* |
| 53 | `aclnnInplaceMaskedFillScalar_MaskedFillAiCore_MaskedFill` | MaskedFill | 48 | 0.18% | `1; 1; ∅`<br>`1,4096; 1,1; ∅`<br>`3; 3; ∅`<br>*…共 16 种* | `1`<br>`1,4096`<br>`3`<br>*…共 16 种* |
| 54 | `aclnnGather_GatherElements_GatherElements` | GatherElements | 36 | 0.13% | `1,119; 1,4`<br>`1,1044; 1,1`<br>`3,119; 3,4`<br>*…共 15 种* | `1,4`<br>`1,1`<br>`3,4`<br>*…共 15 种* |
| 55 | `aclnnMuls_MulAiCore_Mul` | Mul | 36 | 0.13% | `1; ∅`<br>`3; ∅`<br>`6; ∅`<br>*…共 11 种* | `1`<br>`3`<br>`6`<br>*…共 11 种* |
| 56 | `aclnnSubs_SubAiCore_Sub` | Sub | 36 | 0.13% | `1; ∅`<br>`3; ∅`<br>`6; ∅`<br>*…共 5 种* | `1`<br>`3`<br>`6`<br>*…共 5 种* |
| 57 | `aclnnInplaceCopy_TransposeAiCore_Transpose` | Transpose | 34 | 0.12% | `4,3,62080; 3`<br>`4,6,62080; 3`<br>`4,5,62080; 3`<br>*…共 10 种* | `3,4,62080`<br>`6,4,62080`<br>`5,4,62080`<br>*…共 10 种* |
| 58 | `aclnnLtScalar_LessAiCore_Less` | Less | 34 | 0.12% | `1; ∅`<br>`3; ∅`<br>`2; ∅`<br>*…共 17 种* | `1`<br>`3`<br>`2`<br>*…共 17 种* |
| 59 | `aclnnSWhere_SelectV2AiCore_SelectV2` | SelectV2 | 34 | 0.12% | `1,1; 3,1; 3,1`<br>`1,3; 3,3; 3,3`<br>`1,6; 3,6; 3,6`<br>*…共 11 种* | `3,1`<br>`3,3`<br>`3,6`<br>*…共 11 种* |
| 60 | `aclnnBitwiseAndTensor_LogicalAndAiCore_LogicalAnd` | LogicalAnd | 30 | 0.11% | `1; 1`<br>`6912; 6912`<br>`1,1; 1,1`<br>*…共 16 种* | `1`<br>`6912`<br>`1,1`<br>*…共 16 种* |
| 61 | `aclnnClamp_ClipByValueV2AiCore_ClipByValueV2` | ClipByValueV2 | 30 | 0.11% | `1; ∅; ∅`<br>`3; ∅; ∅`<br>`6; ∅; ∅`<br>*…共 11 种* | `1`<br>`3`<br>`6`<br>*…共 11 种* |
| 62 | `aclnnFloorDivides_FloorDivAiCore_FloorDiv` | FloorDiv | 30 | 0.11% | `1; ∅`<br>`3; ∅`<br>`6; ∅`<br>*…共 5 种* | `1`<br>`3`<br>`6`<br>*…共 5 种* |
| 63 | `aclnnGtScalar_GreaterAiCore_Greater` | Greater | 30 | 0.11% | `1; ∅`<br>`3; ∅`<br>`6; ∅`<br>*…共 5 种* | `1`<br>`3`<br>`6`<br>*…共 5 种* |
| 64 | `aclnnArgMax_ArgMaxV2AiCore_ArgMaxV2` | ArgMaxV2 | 24 | 0.09% | `1,248320; ∅`<br>`3,248320; ∅`<br>`6,248320; ∅`<br>*…共 5 种* | `1`<br>`3`<br>`6`<br>*…共 5 种* |
| 65 | `aclnnBitwiseNot_LogicalNotAiCore_LogicalNot` | LogicalNot | 24 | 0.09% | `1`<br>`6912`<br>`265`<br>*…共 11 种* | `1`<br>`6912`<br>`265`<br>*…共 11 种* |
| 66 | `aclnnInplaceCopy_ViewCopyAiCore_ViewCopy` | ViewCopy | 24 | 0.09% | `61443; 2; 2; 1; 3,1; 2; 2; 1`<br>`61443; 2; 2; 1; 3,6912; 2; 2; 1`<br>`61443; 2; 2; 1; 3,265; 2; 2; 1`<br>*…共 11 种* | `61443`<br>`61443`<br>`61443`<br>*…共 11 种* |
| 67 | `aclnnMuls_CastAiCore_Cast` | Cast | 24 | 0.09% | `1`<br>`6912`<br>`265`<br>*…共 11 种* | `1`<br>`6912`<br>`265`<br>*…共 11 种* |
| 68 | `aclnnReduceSum_CastAiCore_Cast` | Cast | 24 | 0.09% | `1,1`<br>`1`<br>`3,1`<br>*…共 10 种* | `1,1`<br>`1`<br>`3,1`<br>*…共 10 种* |
| 69 | `aclnnArange_ArangeAiCore_Range` | Range | 18 | 0.07% | `∅; ∅; ∅` | `4` |
| 70 | `aclnnInplaceCopy_BroadcastToAiCore_BroadcastTo` | BroadcastTo | 18 | 0.07% | `1; 1`<br>`1; 1`<br>`1; 1`<br>*…共 8 种* | `2`<br>`6912`<br>`265`<br>*…共 8 种* |
| 71 | `aclnnSub_CastAiCore_Cast` | Cast | 18 | 0.07% | `6912`<br>`265`<br>`19584`<br>*…共 6 种* | `6912`<br>`265`<br>`19584`<br>*…共 6 种* |
| 72 | `hcom_allReduce_` | hcom_allReduce_ | 16 | 0.06% | `N/A` | `N/A` |
| 73 | `aclnnConstantPadNd_PadV3AiCore_PadV3` | PadV3 | 12 | 0.04% | `265,4096; 4; ∅`<br>`20114,4096; 4; ∅`<br>`10011,4096; 4; ∅`<br>*…共 4 种* | `268,4096`<br>`20116,4096`<br>`10012,4096`<br>*…共 4 种* |
| 74 | `aclnnEmbedding_EmbeddingAiCore_Embedding` | Embedding | 12 | 0.04% | `62080,4096; 1`<br>`62080,4096; 3`<br>`62080,4096; 6`<br>*…共 5 种* | `1,4096`<br>`3,4096`<br>`6,4096`<br>*…共 5 种* |
| 75 | `aclnnEmbedding_GatherV2AiCore_GatherV2` | GatherV2 | 12 | 0.04% | `62080,4096; 6912; 1`<br>`62080,4096; 265; 1`<br>`62080,4096; 19584; 1`<br>*…共 6 种* | `6912,4096`<br>`265,4096`<br>`19584,4096`<br>*…共 6 种* |
| 76 | `aclnnIndexPutImpl_IndexPutV2_IndexPutV2` | IndexPutV2 | 12 | 0.04% | `1,248320; 2; 2; 2; 2; 2`<br>`20480; 1; 1; 1; 1`<br>`3,248320; 6; 2; 2; 6; 6`<br>*…共 10 种* | `1,248320`<br>`20480`<br>`3,248320`<br>*…共 10 种* |
| 77 | `aclnnRemainderTensorScalar_FloorModAiCore_FloorMod` | FloorMod | 12 | 0.04% | `1; ∅`<br>`3; ∅`<br>`6; ∅`<br>*…共 5 种* | `1`<br>`3`<br>`6`<br>*…共 5 种* |
| 78 | `aclnnIndexPutImpl_BroadcastToAiCore_BroadcastTo` | BroadcastTo | 8 | 0.03% | `1; 1`<br>`1; 1`<br>`1; 1`<br>*…共 6 种* | `2`<br>`1`<br>`6`<br>*…共 6 种* |
| 79 | `hcom_allReduce_AicpuKernel` | hcom_allReduce_AicpuKernel | 8 | 0.03% | `N/A` | `N/A` |
| 80 | `_compute_slot_mapping_kernel` | _compute_slot_mapping_kernel | 6 | 0.02% | `2; 6912; 32,1044`<br>`2; 265; 32,1044`<br>`4; 19584; 32,1044`<br>*…共 6 种* | `20544`<br>`20544`<br>`20544`<br>*…共 6 种* |
| 81 | `aclnnAdd_ViewCopyAiCore_ViewCopy` | ViewCopy | 6 | 0.02% | `61443; 2; 2; 1; 3,6912; 2; 2; 1`<br>`61443; 2; 2; 1; 3,265; 2; 2; 1`<br>`61443; 2; 2; 1; 3,19584; 2; 2; 1`<br>*…共 6 种* | `61443`<br>`61443`<br>`61443`<br>*…共 6 种* |
| 82 | `postprocess_mamba_fused_kernel` | postprocess_mamba_fused_kernel | 6 | 0.02% | `32; 32; 32; 32; 32` | `N/A` |
| 83 | `aclnnInplaceScatterValue_BroadcastToAiCore_BroadcastTo` | BroadcastTo | 4 | 0.01% | `∅; 2`<br>`∅; 2`<br>`∅; 2`<br>*…共 4 种* | `1,1`<br>`3,1`<br>`4,1`<br>*…共 4 种* |
| 84 | `aclnnInplaceScatterValue_ScatterElements_ScatterElementsV2` | ScatterElementsV2 | 4 | 0.01% | `1,1; 1,1; 1,1`<br>`3,1; 3,1; 3,1`<br>`6,1; 4,1; 4,1`<br>*…共 4 种* | `1,1`<br>`3,1`<br>`6,1`<br>*…共 4 种* |
| 85 | `batch_memcpy_kernel` | batch_memcpy_kernel | 4 | 0.01% | `90; 90; 90`<br>`270; 270; 270`<br>`360; 360; 360`<br>*…共 4 种* | `90`<br>`270`<br>`360`<br>*…共 4 种* |
| 86 | `RunAicpuIndOpChannelInitV2` | RunAicpuIndOpChannelInitV2 | 2 | 0.01% | `N/A` | `N/A` |
