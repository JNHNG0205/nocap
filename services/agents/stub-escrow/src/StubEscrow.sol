// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// TEST-ONLY stub of the NoCap escrow, for D's Anvil tests. A owns the real contract in contracts/src.
/// Implements only TRD 3.1 (states), 3.3 (functions), 3.4 (events), plus a getJob view (open question to A).
/// The approved evaluator list is fixed at deployment, standing in for the EvaluatorRegistry.
/// Deadline convention: an action is allowed up to and including its deadline; a refund only after it.
contract StubEscrow {
    enum State { None, Funded, Submitted, UnderEvaluation, Completed, Rejected, Refunded }
    enum RefundReason { Expiry, NoConfirmation, EvaluationTimeout }

    struct Job {
        address buyer;
        address seller;
        address evaluator;
        uint256 amount;
        bytes32 specHash;
        bytes buyerEncKey;
        string deliveryCid;
        bytes32 ciphertextHash;
        uint64 expiry;
        uint64 confirmDeadline;
        uint64 evalDeadline;
        uint64 finalDeadline;
        State state;
    }

    event JobFunded(uint256 indexed jobId, address indexed buyer, address indexed seller, address evaluator, uint256 amount, uint64 expiry, bytes32 specHash);
    event JobSubmitted(uint256 indexed jobId, string deliveryCid, bytes32 ciphertextHash, uint64 confirmDeadline);
    event EvaluationRequested(uint256 indexed jobId, uint64 evalDeadline, uint64 finalDeadline);
    event JobCompleted(uint256 indexed jobId, address indexed by, bytes32 reasonHash);
    event JobRejected(uint256 indexed jobId, address indexed evaluator, bytes32 reasonHash);
    event JobRefunded(uint256 indexed jobId, uint8 reason);

    error WrongState();
    error NotAllowed();
    error TooLate();
    error TooEarly();
    error BadInput();

    IERC20 public immutable token;
    uint64 public immutable confirmWindow;
    uint64 public immutable evalWindow;
    uint64 public immutable finalWindow;
    address[] public evaluators;
    mapping(address => bool) public isEvaluator;
    uint256 public nextJobId = 1;
    mapping(uint256 => Job) internal jobs;

    constructor(IERC20 token_, address[] memory evaluators_, uint64 confirmWindow_, uint64 evalWindow_, uint64 finalWindow_) {
        if (evaluators_.length == 0) revert BadInput();
        token = token_;
        evaluators = evaluators_;
        for (uint256 i; i < evaluators_.length; i++) isEvaluator[evaluators_[i]] = true;
        confirmWindow = confirmWindow_;
        evalWindow = evalWindow_;
        finalWindow = finalWindow_;
    }

    function getJob(uint256 jobId) external view returns (Job memory) {
        return jobs[jobId];
    }

    function fund(address seller, uint256 amount, uint64 expiry, bytes32 specHash, bytes calldata buyerEncKey)
        external
        returns (uint256 jobId)
    {
        if (seller == address(0) || seller == msg.sender || amount == 0 || expiry <= block.timestamp) revert BadInput();
        if (buyerEncKey.length != 32) revert BadInput();
        jobId = nextJobId++;
        address evaluator = _pickEvaluator(jobId, msg.sender, seller);
        Job storage j = jobs[jobId];
        j.buyer = msg.sender;
        j.seller = seller;
        j.evaluator = evaluator;
        j.amount = amount;
        j.specHash = specHash;
        j.buyerEncKey = buyerEncKey;
        j.expiry = expiry;
        j.state = State.Funded;
        emit JobFunded(jobId, msg.sender, seller, evaluator, amount, expiry, specHash);
        if (!token.transferFrom(msg.sender, address(this), amount)) revert BadInput();
    }

    function submit(uint256 jobId, string calldata deliveryCid, bytes32 ciphertextHash) external {
        Job storage j = jobs[jobId];
        if (j.state != State.Funded) revert WrongState();
        if (msg.sender != j.seller) revert NotAllowed();
        if (block.timestamp > j.expiry) revert TooLate();
        j.deliveryCid = deliveryCid;
        j.ciphertextHash = ciphertextHash;
        j.confirmDeadline = uint64(block.timestamp) + confirmWindow;
        j.state = State.Submitted;
        emit JobSubmitted(jobId, deliveryCid, ciphertextHash, j.confirmDeadline);
    }

    function confirm(uint256 jobId) external {
        Job storage j = jobs[jobId];
        if (j.state != State.Submitted) revert WrongState();
        if (msg.sender != j.buyer) revert NotAllowed();
        j.state = State.Completed;
        emit JobCompleted(jobId, msg.sender, bytes32(0));
        _pay(j.seller, j.amount);
    }

    function requestEvaluation(uint256 jobId) external {
        Job storage j = jobs[jobId];
        if (j.state != State.Submitted) revert WrongState();
        if (msg.sender != j.seller) revert NotAllowed();
        if (block.timestamp > j.confirmDeadline) revert TooLate();
        j.evalDeadline = uint64(block.timestamp) + evalWindow;
        j.finalDeadline = j.evalDeadline + finalWindow;
        j.state = State.UnderEvaluation;
        emit EvaluationRequested(jobId, j.evalDeadline, j.finalDeadline);
    }

    function complete(uint256 jobId, bytes32 reasonHash) external {
        Job storage j = _verdict(jobId);
        j.state = State.Completed;
        emit JobCompleted(jobId, msg.sender, reasonHash);
        _pay(j.seller, j.amount);
    }

    function reject(uint256 jobId, bytes32 reasonHash) external {
        Job storage j = _verdict(jobId);
        j.state = State.Rejected;
        emit JobRejected(jobId, msg.sender, reasonHash);
        _pay(j.buyer, j.amount);
    }

    function claimRefund(uint256 jobId) external {
        Job storage j = jobs[jobId];
        RefundReason reason;
        if (j.state == State.Funded) {
            if (block.timestamp <= j.expiry) revert TooEarly();
            reason = RefundReason.Expiry;
        } else if (j.state == State.Submitted) {
            if (block.timestamp <= j.confirmDeadline) revert TooEarly();
            reason = RefundReason.NoConfirmation;
        } else if (j.state == State.UnderEvaluation) {
            if (block.timestamp <= j.finalDeadline) revert TooEarly();
            reason = RefundReason.EvaluationTimeout;
        } else {
            revert WrongState();
        }
        j.state = State.Refunded;
        emit JobRefunded(jobId, uint8(reason));
        _pay(j.buyer, j.amount);
    }

    /// Assigned evaluator until evalDeadline; any approved non-party evaluator until finalDeadline (TRD 3.3).
    function _verdict(uint256 jobId) internal view returns (Job storage j) {
        j = jobs[jobId];
        if (j.state != State.UnderEvaluation) revert WrongState();
        if (block.timestamp <= j.evalDeadline) {
            if (msg.sender != j.evaluator) revert NotAllowed();
        } else if (block.timestamp <= j.finalDeadline) {
            if (!isEvaluator[msg.sender] || msg.sender == j.buyer || msg.sender == j.seller) revert NotAllowed();
        } else {
            revert TooLate();
        }
    }

    /// Round-robin over the approved list, skipping the job's parties (TRD 5.4).
    function _pickEvaluator(uint256 jobId, address buyer, address seller) internal view returns (address) {
        uint256 n = evaluators.length;
        for (uint256 i; i < n; i++) {
            address e = evaluators[(jobId + i) % n];
            if (e != buyer && e != seller) return e;
        }
        revert BadInput();
    }

    function _pay(address to, uint256 amount) internal {
        if (!token.transfer(to, amount)) revert BadInput();
    }
}
