package com.owndsh.enterprise.auth.persistence;

import com.owndsh.enterprise.auth.domain.LoginTransaction;

import java.util.Optional;

public interface LoginTransactionStore {
    boolean createTransaction(LoginTransaction transaction);

    Optional<LoginTransaction> find(String transactionId);

    Optional<LoginTransaction> consumeTransaction(String transactionId);

    void deleteTransaction(String transactionId);
}
