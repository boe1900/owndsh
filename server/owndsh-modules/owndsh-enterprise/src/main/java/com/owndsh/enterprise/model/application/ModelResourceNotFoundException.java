package com.owndsh.enterprise.model.application;

public final class ModelResourceNotFoundException extends RuntimeException {
    public ModelResourceNotFoundException() {
        super("model resource not found");
    }
}
