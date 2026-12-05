// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Escrow} from "../src/Escrow.sol";
import {EvaluatorRegistry} from "../src/EvaluatorRegistry.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

/// Drives random calls from every actor; reverts are expected and ignored.
contract EscrowHandler is Test {
    Escrow escrow;
    MockUSDC usdc;
    address[] public parties; // buyers and sellers
    address[] public evaluators;

    constructor(Escrow escrow_, MockUSDC usdc_, address[] memory parties_, address[] memory evaluators_) {
        escrow = escrow_;
        usdc = usdc_;
        parties = parties_;
        evaluators = evaluators_;
    }

    function _job(uint256 seed) internal view returns (uint256) {
        return bound(seed, 1, escrow.jobCount() + 1); // +1 also exercises a missing job
    }

    function _seller(uint256 id) internal view returns (address seller) {
        (, seller,,,,,,,,,) = escrow.jobs(id);
    }

    function _buyer(uint256 id) internal view returns (address buyer) {
        (buyer,,,,,,,,,,) = escrow.jobs(id);
    }

    function fund(uint256 buyerSeed, uint256 sellerSeed, uint256 amount, uint256 expiryIn) external {
        address buyer = parties[buyerSeed % parties.length];
        address seller = parties[sellerSeed % parties.length];
        amount = bound(amount, 1, 1_000e6);
        usdc.mint(buyer, amount);
        vm.startPrank(buyer);
        usdc.approve(address(escrow), amount);
        escrow.fund(seller, amount, uint64(block.timestamp + bound(expiryIn, 1, 2 days)), bytes32(0), "");
        vm.stopPrank();
    }

    function submit(uint256 jobSeed) external {
        uint256 id = _job(jobSeed);
        vm.prank(_seller(id));
        escrow.submit(id, "cid", bytes32(0));
    }

    function confirm(uint256 jobSeed) external {
        uint256 id = _job(jobSeed);
        vm.prank(_buyer(id));
        escrow.confirm(id);
    }

    function requestEvaluation(uint256 jobSeed) external {
        uint256 id = _job(jobSeed);
        vm.prank(_seller(id));
        escrow.requestEvaluation(id);
    }

    function complete(uint256 jobSeed, uint256 evalSeed) external {
        uint256 id = _job(jobSeed);
        vm.prank(evaluators[evalSeed % evaluators.length]);
        escrow.complete(id, bytes32(0));
    }

    function reject(uint256 jobSeed, uint256 evalSeed) external {
        uint256 id = _job(jobSeed);
        vm.prank(evaluators[evalSeed % evaluators.length]);
        escrow.reject(id, bytes32(0));
    }

    function claimRefund(uint256 jobSeed) external {
        escrow.claimRefund(_job(jobSeed));
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 1 days));
    }
}

contract EscrowInvariantTest is Test {
    Escrow escrow;
    MockUSDC usdc;
    EvaluatorRegistry reg;
    EscrowHandler handler;
    address[] evaluators;

    function setUp() public {
        usdc = new MockUSDC();
        evaluators.push(makeAddr("e1"));
        evaluators.push(makeAddr("e2"));
        reg = new EvaluatorRegistry(makeAddr("gov"), evaluators);
        escrow = new Escrow(usdc, reg, 1 hours, 2 hours, 3 hours);

        address[] memory parties = new address[](3);
        parties[0] = makeAddr("p0");
        parties[1] = makeAddr("p1");
        parties[2] = makeAddr("p2");
        handler = new EscrowHandler(escrow, usdc, parties, evaluators);
        targetContract(address(handler));
    }

    /// The escrow holds exactly the sum of open jobs: nothing leaks, nothing is paid twice.
    function invariant_balanceEqualsOpenJobs() public view {
        uint256 open;
        for (uint256 id = 1; id <= escrow.jobCount(); ++id) {
            (,,, uint256 amount,,,,,,, Escrow.State state) = escrow.jobs(id);
            if (
                state == Escrow.State.Funded || state == Escrow.State.Submitted
                    || state == Escrow.State.UnderEvaluation
            ) open += amount;
        }
        assertEq(usdc.balanceOf(address(escrow)), open);
    }

    /// Evaluators never receive funds (TRD 5.4: the evaluator holds no key that can move funds to itself).
    function invariant_evaluatorsNeverPaid() public view {
        for (uint256 i; i < evaluators.length; ++i) {
            assertEq(usdc.balanceOf(evaluators[i]), 0);
        }
    }
}
