# Qwen3.8-27B 算子与 Shape 清单

- 数据来源：`kernel_details.csv`（rank0_61858_20261105231708358_ascend_pt）
- 数据规模：1668432 条 kernel 记录，86 个算子，2583 个「算子 × Shape」组合
- 通信算子：100775 个带独立序号后缀的 `hcom_*` 名已归并到无后缀形式
- 场景：3K-512、TP=2（rank0）、Ascend、vLLM-Ascend、W8A8
- 模型：Qwen3.8-27B（稠密，无 MoE）；hidden=5120、GDN 线性注意力 + M-RoPE 全注意力
- Shape 表示：`a,b,c` 为一个 tensor 的维度，多个入参用 `;` 分隔，`∅` 为空/可选入参，`N/A` 为未采集
- 每格最多列 3 种高频 Shape

| # | 算子名称 | Type | 调用次数 | 占比 | 输入 Shape | 输出 Shape |
|---:|---|---|---:|---:|---|---|
| 1 | `aclnnInplaceCopy_SliceAiCore_Slice` | Slice | 233497 | 13.99% | `32,48; 2; 2`<br>`32,5120; 2; 2`<br>`32,64,128; 3; 3`<br>*…共 87 种* | `32,24`<br>`32,1024`<br>`32,24,128`<br>*…共 87 种* |
| 2 | `aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3` | QuantBatchMatmulV3 | 221705 | 13.29% | `32,3072; 160,192,16,32; 5120; 32`<br>`32,5120; 544,320,16,32; 17408; 32`<br>`32,8704; 160,544,16,32; 5120; 32`<br>*…共 140 种* | `32,5120`<br>`32,17408`<br>`32,5120`<br>*…共 140 种* |
| 3 | `aclnnDynamicQuantV2_DynamicQuantV2_DynamicQuantV2` | DynamicQuantV2 | 164020 | 9.83% | `32,5120`<br>`32,3072`<br>`32,8704`<br>*…共 80 种* | `32,5120; 32; 32`<br>`32,3072; 32; 32`<br>`32,8704; 32; 32`<br>*…共 80 种* |
| 4 | `aclnnAdds_AddAiCore_Add` | Add | 131377 | 7.87% | `5120; ∅`<br>`256; ∅`<br>`24; ∅`<br>*…共 33 种* | `5120`<br>`256`<br>`3,8`<br>*…共 33 种* |
| 5 | `HcclLaunchAicpuKernel` | HcclLaunchAicpuKernel | 100775 | 6.04% | `N/A` | `N/A` |
| 6 | `hcom_allReduce_AicpuKernel` | hcom_allReduce_AicpuKernel | 95910 | 5.75% | `N/A` | `N/A` |
| 7 | `l2norm_fwd_kernel2` | l2norm_fwd_kernel2 | 66528 | 3.99% | `N/A`<br>`224,128`<br>`192,128`<br>*…共 6 种* | `N/A`<br>`224,128`<br>`192,128`<br>*…共 6 种* |
| 8 | `aclnnAddRmsNormDynamicQuantV2_AddRmsNormDynamicQuantAiCore_AddRmsNormDynamicQuant` | AddRmsNormDynamicQuant | 57685 | 3.46% | `32,5120; 32,5120; 5120`<br>`8,5120; 8,5120; 5120`<br>`2716,5120; 2716,5120; 5120`<br>*…共 20 种* | `32,5120; 1; 32,5120; 32; 1`<br>`8,5120; 1; 8,5120; 8; 1`<br>`2716,5120; 1; 2716,5120; 2716; 1`<br>*…共 20 种* |
| 9 | `SwiGlu` | SwiGlu | 46565 | 2.79% | `32,17408`<br>`8,17408`<br>`2716,17408`<br>*…共 20 种* | `32,8704`<br>`8,8704`<br>`2716,8704`<br>*…共 20 种* |
| 10 | `aclnnInplaceZero_ZerosLikeAiCore_ZerosLike` | ZerosLike | 37117 | 2.22% | `32,24,128`<br>`3,8`<br>`8,24,128`<br>*…共 35 种* | `32,24,128`<br>`3,8`<br>`8,24,128`<br>*…共 35 种* |
| 11 | `CausalConv1d` | CausalConv1d | 35472 | 2.13% | `32,5120; 4,5120; ∅; 2005,6,5120; 9; 8; ∅; 8; ∅; ∅; ∅; ∅`<br>`28,5120; 4,5120; ∅; 2005,6,5120; 8; 7; ∅; 7; ∅; ∅; ∅; ∅`<br>`8,5120; 4,5120; ∅; 2005,6,5120; 3; 2; ∅; 2; ∅; ∅; ∅; ∅`<br>*…共 17 种* | `32,5120`<br>`28,5120`<br>`8,5120`<br>*…共 17 种* |
| 12 | `aclnnAddRmsNorm_AddRmsNorm_AddRmsNorm` | AddRmsNorm | 35445 | 2.12% | `32,5120; 32,5120; 5120`<br>`8,5120; 8,5120; 5120`<br>`2716,5120; 2716,5120; 5120`<br>*…共 20 种* | `32,5120; 32,1; 32,5120`<br>`8,5120; 8,1; 8,5120`<br>`2716,5120; 2716,1; 2716,5120`<br>*…共 20 种* |
| 13 | `_layer_norm_fwd_1pass_kernel_npu` | _layer_norm_fwd_1pass_kernel_npu | 33360 | 2.00% | `N/A`<br>`65184,128; 128; 65184,128`<br>`11136,128; 128; 11136,128`<br>*…共 16 种* | `N/A`<br>`65184,128; 65184`<br>`11136,128; 11136`<br>*…共 16 种* |
| 14 | `fused_gdn_gating_kernel` | fused_gdn_gating_kernel | 33360 | 2.00% | `N/A`<br>`24; 2716,24; 2716,24`<br>`24; 464,24; 464,24`<br>*…共 16 种* | `N/A`<br>`1,2716,24; 1,2716,24`<br>`1,464,24; 1,464,24`<br>*…共 16 种* |
| 15 | `aclnnRecurrentGatedDeltaRule_RecurrentGatedDeltaRule_RecurrentGatedDeltaRule` | RecurrentGatedDeltaRule | 33264 | 1.99% | `32,8,128; 32,8,128; 32,24,128; 32,24; 2005,24,128,128; 9; 32; 32,24; 8`<br>`28,8,128; 28,8,128; 28,24,128; 28,24; 2005,24,128,128; 8; 28; 28,24; 7`<br>`8,8,128; 8,8,128; 8,24,128; 8,24; 2005,24,128,128; 3; 8; 8,24; 2`<br>*…共 8 种* | `32,24,128; 2005,24,128,128`<br>`28,24,128; 2005,24,128,128`<br>`8,24,128; 2005,24,128,128`<br>*…共 8 种* |
| 16 | `aclnnContiguous_SliceAiCore_Slice` | Slice | 31248 | 1.87% | `32,8192; 2; 2`<br>`8,8192; 2; 2`<br>`16,8192; 2; 2`<br>*…共 7 种* | `32,5120`<br>`8,5120`<br>`16,5120`<br>*…共 7 种* |
| 17 | `aclnnIndex_IndexAiCore_Index` | Index | 28471 | 1.71% | `1048576,64; 1; 3; 3,32`<br>`32,5120; 1; 2; 8`<br>`3,16385; 2; 2; 8`<br>*…共 265 种* | `3,32,64`<br>`8,5120`<br>`3,8`<br>*…共 265 种* |
| 18 | `aclnnIndexSelect_GatherV2AiCore_GatherV2` | GatherV2 | 17358 | 1.04% | `8,4; 8; 1`<br>`8; 8; 1`<br>`1,2716,24; 28; 1`<br>*…共 90 种* | `8,4`<br>`8`<br>`1,28,24`<br>*…共 90 种* |
| 19 | `aclnnMul_MulAiCore_Mul` | Mul | 15985 | 0.96% | `98304; 98304`<br>`8; 8`<br>`32; 32`<br>*…共 47 种* | `32,3072`<br>`8`<br>`32`<br>*…共 47 种* |
| 20 | `FusedInferAttentionScore` | FusedInferAttentionScore | 13953 | 0.84% | `32,12,256; 14035,128,512; 14035,128,512; ∅; 2048,2048; 8; 8; ∅; ∅; ∅; ∅; ∅; ∅; ∅; 8,1043; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅`<br>`28,12,256; 14035,128,512; 14035,128,512; ∅; 2048,2048; 7; 7; ∅; ∅; ∅; ∅; ∅; ∅; ∅; 7,1043; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅`<br>`8,12,256; 14035,128,512; 14035,128,512; ∅; 2048,2048; 2; 2; ∅; ∅; ∅; ∅; ∅; ∅; ∅; 2,1043; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅; ∅`<br>*…共 23 种* | `32,12,256; ∅`<br>`28,12,256; ∅`<br>`8,12,256; ∅`<br>*…共 23 种* |
| 21 | `aclnnInplaceCopy_CastAiCore_Cast` | Cast | 13327 | 0.80% | `8`<br>`8,4`<br>`8,248320`<br>*…共 79 种* | `8`<br>`8,4`<br>`8,248320`<br>*…共 79 种* |
| 22 | `aclnnIndex_SliceAiCore_Slice` | Slice | 13205 | 0.79% | `3,16385; 2; 2`<br>`3,16385; 2; 2`<br>`3,16385; 2; 2`<br>*…共 20 种* | `3,32`<br>`3,8`<br>`3,2716`<br>*…共 20 种* |
| 23 | `aclnnScatterPaKvCache_ScatterPaKvCache_ScatterPaKvCache` | ScatterPaKvCache | 13205 | 0.79% | `16384; 1839595520; 32; 16384; 1839529984`<br>`16384; 600309760; 32; 16384; 600244224`<br>`16384; 3055681536; 32; 16384; 3055616000`<br>*…共 355 种* | `1839595520; 1839529984`<br>`600309760; 600244224`<br>`3055681536; 3055616000`<br>*…共 355 种* |
| 24 | `aclnnSigmoid_SigmoidAiCore_Sigmoid` | Sigmoid | 13205 | 0.79% | `32,3072`<br>`8,3072`<br>`2716,3072`<br>*…共 20 种* | `32,3072`<br>`8,3072`<br>`2716,3072`<br>*…共 20 种* |
| 25 | `split_qkv_rmsnorm_mrope_kernel` | split_qkv_rmsnorm_mrope_kernel | 13205 | 0.79% | `N/A`<br>`2716,7168; 256; 256; 3,2716,64`<br>`464,7168; 256; 256; 3,464,64`<br>*…共 16 种* | `N/A`<br>`2716,3072`<br>`464,3072`<br>*…共 16 种* |
| 26 | `aclnnInplaceFillScalar_FillAiCore_Fill` | Fill | 9770 | 0.59% | `1; ∅`<br>`1; ∅`<br>`1; ∅`<br>*…共 59 种* | `16440`<br>`16416`<br>`16415`<br>*…共 59 种* |
| 27 | `aclnnSub_SubAiCore_Sub` | Sub | 8602 | 0.52% | `8; 8`<br>`32; 32`<br>`7; 7`<br>*…共 29 种* | `8`<br>`32`<br>`7`<br>*…共 29 种* |
| 28 | `RmsNorm` | RmsNorm | 6950 | 0.42% | `32,5120; 5120`<br>`8,5120; 5120`<br>`2716,5120; 5120`<br>*…共 20 种* | `32,5120; 32,1`<br>`8,5120; 8,1`<br>`2716,5120; 2716,1`<br>*…共 20 种* |
| 29 | `aclnnInplaceCopy_TransposeAiCore_Transpose` | Transpose | 6906 | 0.41% | `2,8,124160; 3`<br>`2,32,2560; 3`<br>`3,8; 2`<br>*…共 50 种* | `8,2,124160`<br>`32,2,2560`<br>`8,3`<br>*…共 50 种* |
| 30 | `aclnnChunkGatedDeltaRuleFwd_TransposeAiCore_Transpose` | Transpose | 6624 | 0.40% | `1,2688,24; 3`<br>`1,436,24; 3`<br>`1,24,2688; 3`<br>*…共 18 种* | `1,24,2688`<br>`1,24,436`<br>`1,2688,24`<br>*…共 18 种* |
| 31 | `aclnnAdd_AddAiCore_Add` | Add | 6253 | 0.37% | `8; 8`<br>`8; 4`<br>`32; 32`<br>*…共 70 种* | `8`<br>`8,4`<br>`8`<br>*…共 70 种* |
| 32 | `aclnnGeScalar_GreaterEqual_GreaterEqual` | GreaterEqual | 6253 | 0.37% | `8; ∅`<br>`32; ∅`<br>`2; ∅`<br>*…共 29 种* | `8`<br>`32`<br>`2`<br>*…共 29 种* |
| 33 | `aclnnInplaceMaskedFillScalar_MaskedFillAiCore_MaskedFill` | MaskedFill | 6253 | 0.37% | `8; 8; ∅`<br>`8,5120; 8,1; ∅`<br>`32,5120; 32,1; ∅`<br>*…共 51 种* | `8`<br>`8,5120`<br>`32,5120`<br>*…共 51 种* |
| 34 | `aclnnInplaceCopy_TensorMoveAiCore_TensorMove` | TensorMove | 6211 | 0.37% | `2716,24,128`<br>`8343552`<br>`464,24,128`<br>*…共 65 种* | `2716,24,128`<br>`8343552`<br>`464,24,128`<br>*…共 65 种* |
| 35 | `aclnnSWhere_SelectV2AiCore_SelectV2` | SelectV2 | 4885 | 0.29% | `1,8; 3,8; 3,8`<br>`8; 8; 8`<br>`1,2; 3,2; 3,2`<br>*…共 16 种* | `3,8`<br>`8`<br>`3,2`<br>*…共 16 种* |
| 36 | `hcom_allGather_AicpuKernel` | hcom_allGather_AicpuKernel | 4865 | 0.29% | `N/A` | `N/A` |
| 37 | `aclnnIndexSelect_SliceAiCore_Slice` | Slice | 4356 | 0.26% | `2716,8192; 2; 2`<br>`464,8192; 2; 2`<br>`892,8192; 2; 2`<br>*…共 17 种* | `2716,5120`<br>`464,5120`<br>`892,5120`<br>*…共 17 种* |
| 38 | `aclnnInplaceIndexCopy_IndexPutV2_IndexPutV2` | IndexPutV2 | 4224 | 0.25% | `1,2716,24,128; 1,28,24,128; 4; 4; 28`<br>`1,2716,24,128; 1,2688,24,128; 4; 4; 2688`<br>`1,464,24,128; 1,28,24,128; 4; 4; 28`<br>*…共 26 种* | `1,2716,24,128`<br>`1,2716,24,128`<br>`1,464,24,128`<br>*…共 26 种* |
| 39 | `aclnnGather_GatherElements_GatherElements` | GatherElements | 4170 | 0.25% | `8,152; 8,4`<br>`8,1043; 8,1`<br>`8,4; 8,1`<br>*…共 35 种* | `8,4`<br>`8,1`<br>`8,1`<br>*…共 35 种* |
| 40 | `aclnnMuls_MulAiCore_Mul` | Mul | 4170 | 0.25% | `8; ∅`<br>`32; ∅`<br>`2; ∅`<br>*…共 29 种* | `8`<br>`32`<br>`2`<br>*…共 29 种* |
| 41 | `aclnnBitwiseAndTensor_LogicalAndAiCore_LogicalAnd` | LogicalAnd | 4168 | 0.25% | `8; 8`<br>`32; 32`<br>`8,4; 8,4`<br>*…共 38 种* | `8`<br>`32`<br>`8,4`<br>*…共 38 种* |
| 42 | `aclnnClamp_ClipByValueV2AiCore_ClipByValueV2` | ClipByValueV2 | 4168 | 0.25% | `8; ∅; ∅`<br>`32; ∅; ∅`<br>`7; ∅; ∅`<br>*…共 26 种* | `8`<br>`32`<br>`7`<br>*…共 26 种* |
| 43 | `aclnnArange_ArangeAiCore_Range` | Range | 4032 | 0.24% | `∅; ∅; ∅`<br>`∅; ∅; ∅`<br>`∅; ∅; ∅`<br>*…共 8 种* | `4`<br>`32`<br>`28`<br>*…共 8 种* |
| 44 | `aclnnLtScalar_LessAiCore_Less` | Less | 3499 | 0.21% | `8; ∅`<br>`32; ∅`<br>`8,4; ∅`<br>*…共 37 种* | `8`<br>`32`<br>`8,4`<br>*…共 37 种* |
| 45 | `aclnnFloorDivides_FloorDivAiCore_FloorDiv` | FloorDiv | 3475 | 0.21% | `8; ∅`<br>`7; ∅`<br>`2; ∅`<br>*…共 8 种* | `8`<br>`7`<br>`2`<br>*…共 8 种* |
| 46 | `aclnnArgMax_ArgMaxV2AiCore_ArgMaxV2` | ArgMaxV2 | 3473 | 0.21% | `8,248320; ∅`<br>`24,248320; ∅`<br>`2,248320; ∅`<br>*…共 14 种* | `8`<br>`24`<br>`2`<br>*…共 14 种* |
| 47 | `aclnnSubs_SubAiCore_Sub` | Sub | 2784 | 0.17% | `8; ∅`<br>`7; ∅`<br>`2; ∅`<br>*…共 8 种* | `8`<br>`7`<br>`2`<br>*…共 8 种* |
| 48 | `aclnnBitwiseNot_LogicalNotAiCore_LogicalNot` | LogicalNot | 2780 | 0.17% | `8`<br>`32`<br>`28`<br>*…共 27 种* | `8`<br>`32`<br>`28`<br>*…共 27 种* |
| 49 | `aclnnInplaceCopy_ViewCopyAiCore_ViewCopy` | ViewCopy | 2780 | 0.17% | `49155; 2; 2; 1; 3,8; 2; 2; 1`<br>`49155; 2; 2; 1; 3,32; 2; 2; 1`<br>`49155; 2; 2; 1; 3,28; 2; 2; 1`<br>*…共 27 种* | `49155`<br>`49155`<br>`49155`<br>*…共 27 种* |
| 50 | `aclnnMatmul_MatMulV3Common_MatMulV3` | MatMulV3 | 2780 | 0.17% | `8,5120; 124160,5120`<br>`32,5120; 124160,5120`<br>`2,5120; 124160,5120`<br>*…共 21 种* | `8,124160`<br>`32,124160`<br>`2,124160`<br>*…共 21 种* |
| 51 | `aclnnMul_CastAiCore_Cast` | Cast | 2780 | 0.17% | `8`<br>`32`<br>`28`<br>*…共 27 种* | `8`<br>`32`<br>`28`<br>*…共 27 种* |
| 52 | `aclnnMuls_CastAiCore_Cast` | Cast | 2780 | 0.17% | `8`<br>`32`<br>`28`<br>*…共 27 种* | `8`<br>`32`<br>`28`<br>*…共 27 种* |
| 53 | `aclnnReduceSum_CastAiCore_Cast` | Cast | 2780 | 0.17% | `8,4`<br>`8`<br>`7,4`<br>*…共 17 种* | `8,4`<br>`8`<br>`7,4`<br>*…共 17 种* |
| 54 | `aclnnGtScalar_GreaterAiCore_Greater` | Greater | 2221 | 0.13% | `32; ∅`<br>`8; ∅`<br>`32; ∅`<br>*…共 16 种* | `8`<br>`8`<br>`7`<br>*…共 16 种* |
| 55 | `_gather_ssm_states_kernel` | _gather_ssm_states_kernel | 2208 | 0.13% | `2005,24,128,128; 1; 1`<br>`2005,24,128,128; 2; 2`<br>`2005,24,128,128; 7; 7`<br>*…共 5 种* | `1,24,128,128`<br>`2,24,128,128`<br>`7,24,128,128`<br>*…共 5 种* |
| 56 | `_scatter_ssm_states_kernel` | _scatter_ssm_states_kernel | 2208 | 0.13% | `1; 1,24,128,128`<br>`2; 2,24,128,128`<br>`7; 7,24,128,128`<br>*…共 5 种* | `2005,24,128,128`<br>`2005,24,128,128`<br>`2005,24,128,128`<br>*…共 5 种* |
| 57 | `aclnnChunkGatedDeltaRuleFwd_CastAiCore_Cast` | Cast | 2208 | 0.13% | `1,2688,24`<br>`1,436,24`<br>`1,872,24`<br>*…共 9 种* | `1,2688,24`<br>`1,436,24`<br>`1,872,24`<br>*…共 9 种* |
| 58 | `aclnnChunkGatedDeltaRuleFwd_ChunkFwdH_ChunkFwdH` | ChunkFwdH | 2208 | 0.13% | `1,8,2688,128; 1,24,2688,128; 1,24,2688,128; 1,24,2688; 1,24,128,128; 2; 84`<br>`1,8,436,128; 1,24,436,128; 1,24,436,128; 1,24,436; 1,24,128,128; 2; 14`<br>`1,8,872,128; 1,24,872,128; 1,24,872,128; 1,24,872; 2,24,128,128; 3; 28`<br>*…共 9 种* | `1,42,24,128,128; 1,24,2688,128; 393216`<br>`1,7,24,128,128; 1,24,436,128; 393216`<br>`1,14,24,128,128; 1,24,872,128; 786432`<br>*…共 9 种* |
| 59 | `aclnnChunkGatedDeltaRuleFwd_ChunkFwdO_ChunkFwdO` | ChunkFwdO | 2208 | 0.13% | `1,8,2688,128; 1,8,2688,128; 1,24,2688,128; 1,42,24,128,128; 1,24,2688; 2; 84`<br>`1,8,436,128; 1,8,436,128; 1,24,436,128; 1,7,24,128,128; 1,24,436; 2; 14`<br>`1,8,872,128; 1,8,872,128; 1,24,872,128; 1,14,24,128,128; 1,24,872; 3; 28`<br>*…共 9 种* | `8257536`<br>`1339392`<br>`2678784`<br>*…共 9 种* |
| 60 | `aclnnChunkGatedDeltaRuleFwd_ChunkGatedDeltaRuleFwdPrepare_ChunkGatedDeltaRuleFwdPrepare` | ChunkGatedDeltaRuleFwdPrepare | 2208 | 0.13% | `1,8,2688,128; 1,8,2688,128; 1,24,2688,128; 1,24,2688; 1,24,2688; 2; 84`<br>`1,8,436,128; 1,8,436,128; 1,24,436,128; 1,24,436; 1,24,436; 2; 14`<br>`1,8,872,128; 1,8,872,128; 1,24,872,128; 1,24,872; 1,24,872; 3; 28`<br>*…共 9 种* | `1,24,2688; 1,24,2688,128; 1,24,2688,128; 1,24,2688,64; 1,8,2688,128; 1,8,2688,128; 1,8,2688; 1,8,2688; 1,24,2688`<br>`1,24,436; 1,24,436,128; 1,24,436,128; 1,24,436,64; 1,8,436,128; 1,8,436,128; 1,8,436; 1,8,436; 1,24,436`<br>`1,24,872; 1,24,872,128; 1,24,872,128; 1,24,872,64; 1,8,872,128; 1,8,872,128; 1,8,872; 1,8,872; 1,24,872`<br>*…共 9 种* |
| 61 | `aclnnCat_ConcatD_ConcatD` | ConcatD | 2085 | 0.12% | `32,5120; 32,5120`<br>`8,5120; 8,5120`<br>`2716,5120; 2716,5120`<br>*…共 20 种* | `32,10240`<br>`8,10240`<br>`2716,10240`<br>*…共 20 种* |
| 62 | `aclnnNeScalar_NotEqualAiCore_NotEqual` | NotEqual | 2085 | 0.12% | `8,4; ∅`<br>`8; ∅`<br>`7,4; ∅`<br>*…共 17 种* | `8,4`<br>`8`<br>`7,4`<br>*…共 17 种* |
| 63 | `aclnnSub_CastAiCore_Cast` | Cast | 2085 | 0.12% | `32`<br>`28`<br>`8`<br>*…共 23 种* | `32`<br>`28`<br>`8`<br>*…共 23 种* |
| 64 | `aclnnEmbedding_EmbeddingAiCore_Embedding` | Embedding | 1572 | 0.09% | `124160,5120; 8`<br>`124160,5120; 28`<br>`124160,5120; 2`<br>*…共 11 种* | `8,5120`<br>`28,5120`<br>`2,5120`<br>*…共 11 种* |
| 65 | `aclnnReduceSum_ReduceSumOpAiCore_ReduceSum` | ReduceSum | 1390 | 0.08% | `8,4; 1`<br>`7,4; 1`<br>`2,4; 1`<br>*…共 9 种* | `8`<br>`7`<br>`2`<br>*…共 9 种* |
| 66 | `aclnnRemainderTensorScalar_FloorModAiCore_FloorMod` | FloorMod | 1390 | 0.08% | `8; ∅`<br>`7; ∅`<br>`2; ∅`<br>*…共 8 种* | `8`<br>`7`<br>`2`<br>*…共 8 种* |
| 67 | `aclnnInplaceScatter_ScatterElements_ScatterElementsV2` | ScatterElementsV2 | 1386 | 0.08% | `16384; 8; 8`<br>`16384; 24; 24`<br>`16384; 7; 7`<br>*…共 14 种* | `16384`<br>`16384`<br>`16384`<br>*…共 14 种* |
| 68 | `aclnnConstantPadNd_PadV3AiCore_PadV3` | PadV3 | 1298 | 0.08% | `8,1043; 4; ∅`<br>`8; 2; ∅`<br>`2,1043; 4; ∅`<br>*…共 10 种* | `32,1043`<br>`32`<br>`8,1043`<br>*…共 10 种* |
| 69 | `aclnnEmbedding_GatherV2AiCore_GatherV2` | GatherV2 | 1208 | 0.07% | `124160,5120; 32; 1`<br>`124160,5120; 2716; 1`<br>`124160,5120; 464; 1`<br>*…共 16 种* | `32,5120`<br>`2716,5120`<br>`464,5120`<br>*…共 16 种* |
| 70 | `_compute_slot_mapping_kernel` | _compute_slot_mapping_kernel | 695 | 0.04% | `9; 32; 32,1043`<br>`8; 28; 32,1043`<br>`3; 8; 32,1043`<br>*…共 23 种* | `16448`<br>`16448`<br>`16448`<br>*…共 23 种* |
| 71 | `aclnnAdd_ViewCopyAiCore_ViewCopy` | ViewCopy | 695 | 0.04% | `49155; 2; 2; 1; 3,32; 2; 2; 1`<br>`49155; 2; 2; 1; 3,28; 2; 2; 1`<br>`49155; 2; 2; 1; 3,8; 2; 2; 1`<br>*…共 23 种* | `49155`<br>`49155`<br>`49155`<br>*…共 23 种* |
| 72 | `aclnnIndexPutImpl_IndexPutV2_IndexPutV2` | IndexPutV2 | 695 | 0.04% | `16384; 8; 1; 1; 8`<br>`16384; 7; 1; 1; 7`<br>`16384; 2; 1; 1; 2`<br>*…共 8 种* | `16384`<br>`16384`<br>`16384`<br>*…共 8 种* |
| 73 | `postprocess_mamba_fused_kernel` | postprocess_mamba_fused_kernel | 695 | 0.04% | `32; 32; 32; 32; 32` | `N/A` |
| 74 | `aclnnEqScalar_EqualAiCore_Equal` | Equal | 693 | 0.04% | `32; ∅`<br>`8; ∅`<br>`2716; ∅`<br>*…共 18 种* | `32`<br>`8`<br>`2716`<br>*…共 18 种* |
| 75 | `aclnnSWhere_CastAiCore_Cast` | Cast | 693 | 0.04% | `8`<br>`7`<br>`2`<br>*…共 8 种* | `8`<br>`7`<br>`2`<br>*…共 8 种* |
| 76 | `prepare_inputs_padded_kernel` | prepare_inputs_padded_kernel | 693 | 0.04% | `8; 8; 9`<br>`7; 7; 8`<br>`2; 2; 3`<br>*…共 8 种* | `8; 8`<br>`7; 7`<br>`2; 2`<br>*…共 8 种* |
| 77 | `rejection_greedy_sample_triton` | rejection_greedy_sample_triton | 693 | 0.04% | `8; 24; 24; 8,1`<br>`8; 21; 21; 8,1`<br>`7; 21; 21; 7,1`<br>*…共 17 种* | `8,4`<br>`8,4`<br>`7,4`<br>*…共 17 种* |
| 78 | `aclnnCumsum_CumsumAiCore_Cumsum` | Cumsum | 264 | 0.02% | `1; 1`<br>`7; 1`<br>`5; 1`<br>*…共 6 种* | `1`<br>`7`<br>`5`<br>*…共 6 种* |
| 79 | `aclnnRepeatInterleave_CastAiCore_Cast` | Cast | 264 | 0.02% | `8`<br>`2716`<br>`464`<br>*…共 17 种* | `8`<br>`2716`<br>`464`<br>*…共 17 种* |
| 80 | `aclnnRepeatInterleave_RepeatInterleave_RepeatInterleave` | RepeatInterleave | 132 | 0.01% | `8; 8`<br>`8; 8`<br>`7; 7`<br>*…共 13 种* | `2716`<br>`464`<br>`892`<br>*…共 13 种* |
| 81 | `aclnnSort_SortAiCoreForDavid_Sort` | Sort | 132 | 0.01% | `2716`<br>`464`<br>`892`<br>*…共 13 种* | `2716; 2716`<br>`464; 464`<br>`892; 892`<br>*…共 13 种* |
| 82 | `batch_memcpy_kernel` | batch_memcpy_kernel | 52 | 0.00% | `96; 96; 96`<br>`192; 192; 192`<br>`480; 480; 480`<br>*…共 4 种* | `96`<br>`192`<br>`480`<br>*…共 4 种* |
| 83 | `aclnnInplaceScatterValue_BroadcastToAiCore_BroadcastTo` | BroadcastTo | 24 | 0.00% | `∅; 2`<br>`∅; 2`<br>`∅; 2`<br>*…共 4 种* | `1,4`<br>`2,4`<br>`1,1`<br>*…共 4 种* |
| 84 | `aclnnInplaceScatterValue_ScatterUpdateAiCore_ScatterUpdate` | ScatterUpdate | 23 | 0.00% | `8,4; 1; 1,4`<br>`8,4; 2; 2,4`<br>`2,4; 1; 1,4`<br>*…共 6 种* | `8,4`<br>`8,4`<br>`2,4`<br>*…共 6 种* |
| 85 | `aclnnIndexPutImpl_BroadcastToAiCore_BroadcastTo` | BroadcastTo | 7 | 0.00% | `1; 1` | `1` |
| 86 | `aclnnInplaceScatterValue_ScatterElements_ScatterElementsV2` | ScatterElementsV2 | 1 | 0.00% | `1,1; 1,1; 1,1` | `1,1` |
