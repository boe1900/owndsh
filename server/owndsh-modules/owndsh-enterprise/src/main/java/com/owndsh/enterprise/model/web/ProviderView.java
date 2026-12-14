package com.owndsh.enterprise.model.web;
import com.owndsh.enterprise.model.domain.*;
public record ProviderView(String id,String providerKey,String name,String description,ModelStatus status,long revision){
 public static ProviderView from(ModelProvider p){return new ProviderView(Long.toString(p.id()),p.providerKey(),p.name(),p.description(),p.status(),p.revision());}
}
