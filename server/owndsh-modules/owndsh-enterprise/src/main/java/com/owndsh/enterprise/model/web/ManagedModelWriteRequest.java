package com.owndsh.enterprise.model.web;
import com.owndsh.enterprise.model.application.ManagedModelSpec;import com.owndsh.enterprise.model.domain.*;import tools.jackson.databind.JsonNode;import java.util.List;
public record ManagedModelWriteRequest(long connectionId,String modelId,String name,Integer contextWindow,Integer maxTokens,List<String> input,JsonNode reasoningEfforts,JsonNode compat,int sortOrder){
 public ManagedModelSpec spec(){return new ManagedModelSpec(connectionId,modelId,name,contextWindow,maxTokens,input==null?null:input.stream().map(v->ModelInputModality.valueOf(v.toUpperCase())).toList(),ModelReasoningEfforts.fromJson(reasoningEfforts),ModelReasoningCompat.fromJson(compat),sortOrder);}
}
