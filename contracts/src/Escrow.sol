// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EvaluatorRegistry} from "./EvaluatorRegistry.sol";

/// @notice ERC-8183-style job escrow with a designated evaluator (TRD 3).
/// Funds only ever move to a job's buyer or seller. There is no admin function.
/// buyerEncKey and deliveryCid live only in events (JobFunded, JobSubmitted), not storage, so the
/// contract deploys under Tachi's 1M gas cap. Read them from logs.
contract Escrow {
    using SafeERC20 for IERC20;

    enum State {
        None,
        Funded,
        Submitted,
        UnderEvaluation,
        Completed,
        Rejected,
        Refunded
    }

    enum RefundReason {
        Expiry,
        NoConfirmation,
        EvaluationTimeout
    }

    struct Job {
        address buyer;
        address seller;
        address evaluator;
        uint256 amount;
        bytes32 specHash;
        bytes32 ciphertextHash;
        uint64 expiry;
        uint64 confirmDeadline;
        uint64 evalDeadline;
        uint64 finalDeadline;
        State state;
    }

    IERC20 public immutable token;
    EvaluatorRegistry public immutable registry;
    uint64 public immutable confirmWindow;
    uint64 public immutable evalWindow;
    uint64 public immutable takeoverWindow;

    uint256 public jobCount;
    uint256 private evaluatorCursor;
    /// Auto-getter returns the Job fields as a tuple (cheaper to deploy than a struct-returning getJob).
    mapping(uint256 => Job) public jobs;

    event JobFunded(
        uint256 indexed jobId,
        address indexed buyer,
        address indexed seller,
        address evaluator,
        uint256 amount,
        uint64 expiry,
        bytes32 specHash,
        bytes buyerEncKey
    );
    event JobSubmitted(uint256 indexed jobId, string deliveryCid, bytes32 ciphertextHash, uint64 confirmDeadline);
    event EvaluationRequested(uint256 indexed jobId, uint64 evalDeadline, uint64 finalDeadline);
    event JobCompleted(uint256 indexed jobId, address indexed by, bytes32 reasonHash);
    event JobRejected(uint256 indexed jobId, address indexed evaluator, bytes32 reasonHash);
    event JobRefunded(uint256 indexed jobId, RefundReason reason);

    error ZeroAmount();
    error BadExpiry();
    error NoEligibleEvaluator();
    error WrongState();
    error NotBuyer();
    error NotSeller();
    error NotEvaluator();
    error DeadlinePassed();
    error TooEarly();

    constructor(
        IERC20 token_,
        EvaluatorRegistry registry_,
        uint64 confirmWindow_,
        uint64 evalWindow_,
        uint64 takeoverWindow_
    ) {
        token = token_;
        registry = registry_;
        confirmWindow = confirmWindow_;
        evalWindow = evalWindow_;
        takeoverWindow = takeoverWindow_;
    }

    function fund(address seller, uint256 amount, uint64 expiry, bytes32 specHash, bytes calldata buyerEncKey)
        external
        returns (uint256 jobId)
    {
        if (amount == 0) revert ZeroAmount();
        if (expiry <= block.timestamp) revert BadExpiry();

        jobId = ++jobCount;
        Job storage job = jobs[jobId];
        job.buyer = msg.sender;
        job.seller = seller;
        job.evaluator = _assignEvaluator(msg.sender, seller);
        job.amount = amount;
        job.specHash = specHash;
        job.expiry = expiry;
        job.state = State.Funded;

        emit JobFunded(jobId, msg.sender, seller, job.evaluator, amount, expiry, specHash, buyerEncKey);
        token.safeTransferFrom(msg.sender, address(this), amount);
    }

    function submit(uint256 jobId, string calldata deliveryCid, bytes32 ciphertextHash) external {
        Job storage job = jobs[jobId];
        if (job.state != State.Funded) revert WrongState();
        if (msg.sender != job.seller) revert NotSeller();
        if (block.timestamp > job.expiry) revert DeadlinePassed();

        job.ciphertextHash = ciphertextHash;
        job.confirmDeadline = uint64(block.timestamp) + confirmWindow;
        job.state = State.Submitted;
        emit JobSubmitted(jobId, deliveryCid, ciphertextHash, job.confirmDeadline);
    }

    function confirm(uint256 jobId) external {
        Job storage job = jobs[jobId];
        if (job.state != State.Submitted) revert WrongState();
        if (msg.sender != job.buyer) revert NotBuyer();

        job.state = State.Completed;
        emit JobCompleted(jobId, msg.sender, bytes32(0));
        token.safeTransfer(job.seller, job.amount);
    }

    function requestEvaluation(uint256 jobId) external {
        Job storage job = jobs[jobId];
        if (job.state != State.Submitted) revert WrongState();
        if (msg.sender != job.seller) revert NotSeller();
        if (block.timestamp > job.confirmDeadline) revert DeadlinePassed();

        job.evalDeadline = uint64(block.timestamp) + evalWindow;
        job.finalDeadline = job.evalDeadline + takeoverWindow;
        job.state = State.UnderEvaluation;
        emit EvaluationRequested(jobId, job.evalDeadline, job.finalDeadline);
    }

    function complete(uint256 jobId, bytes32 reasonHash) external {
        Job storage job = jobs[jobId];
        _checkEvaluator(job);

        job.state = State.Completed;
        emit JobCompleted(jobId, msg.sender, reasonHash);
        token.safeTransfer(job.seller, job.amount);
    }

    function reject(uint256 jobId, bytes32 reasonHash) external {
        Job storage job = jobs[jobId];
        _checkEvaluator(job);

        job.state = State.Rejected;
        emit JobRejected(jobId, msg.sender, reasonHash);
        token.safeTransfer(job.buyer, job.amount);
    }

    function claimRefund(uint256 jobId) external {
        Job storage job = jobs[jobId];
        RefundReason reason;
        if (job.state == State.Funded) {
            if (block.timestamp <= job.expiry) revert TooEarly();
            reason = RefundReason.Expiry;
        } else if (job.state == State.Submitted) {
            if (block.timestamp <= job.confirmDeadline) revert TooEarly();
            reason = RefundReason.NoConfirmation;
        } else if (job.state == State.UnderEvaluation) {
            if (block.timestamp <= job.finalDeadline) revert TooEarly();
            reason = RefundReason.EvaluationTimeout;
        } else {
            revert WrongState();
        }

        job.state = State.Refunded;
        emit JobRefunded(jobId, reason);
        token.safeTransfer(job.buyer, job.amount);
    }

    /// Round-robin over the approved list, skipping any evaluator who is a party to the job (TRD 5.4).
    function _assignEvaluator(address buyer, address seller) private returns (address) {
        uint256 n = registry.count();
        for (uint256 i; i < n; ++i) {
            address candidate = registry.evaluatorAt(evaluatorCursor++ % n);
            if (candidate != buyer && candidate != seller) return candidate;
        }
        revert NoEligibleEvaluator();
    }

    /// Assigned evaluator until evalDeadline; any approved non-party evaluator until finalDeadline (TRD 3.3).
    function _checkEvaluator(Job storage job) private view {
        if (job.state != State.UnderEvaluation) revert WrongState();
        if (block.timestamp > job.finalDeadline) revert DeadlinePassed();
        if (!registry.isApproved(msg.sender)) revert NotEvaluator();
        if (block.timestamp <= job.evalDeadline) {
            if (msg.sender != job.evaluator) revert NotEvaluator();
        } else if (msg.sender == job.buyer || msg.sender == job.seller) {
            revert NotEvaluator();
        }
    }
}
