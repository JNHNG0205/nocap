// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Escrow} from "../src/Escrow.sol";
import {EvaluatorRegistry} from "../src/EvaluatorRegistry.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

contract EscrowTest is Test {
    uint64 constant CONFIRM_WINDOW = 1 hours;
    uint64 constant EVAL_WINDOW = 2 hours;
    uint64 constant TAKEOVER_WINDOW = 3 hours;
    uint256 constant PRICE = 1e6; // $1

    address gov = makeAddr("gov");
    address buyer = makeAddr("buyer");
    address seller = makeAddr("seller");
    address e1 = makeAddr("e1");
    address e2 = makeAddr("e2");
    address stranger = makeAddr("stranger");

    bytes32 constant SPEC = keccak256("request+agent-context");
    bytes constant ENC_KEY = hex"0102030405060708091011121314151617181920212223242526272829303132";
    string constant CID = "bafyciphertext";
    bytes32 constant CT_HASH = keccak256("ciphertext");
    bytes32 constant REASON = keccak256("reason");

    MockUSDC usdc;
    EvaluatorRegistry reg;
    Escrow escrow;

    function setUp() public {
        usdc = new MockUSDC();
        address[] memory initial = new address[](2);
        initial[0] = e1;
        initial[1] = e2;
        reg = new EvaluatorRegistry(gov, initial);
        escrow = new Escrow(usdc, reg, CONFIRM_WINDOW, EVAL_WINDOW, TAKEOVER_WINDOW);

        usdc.mint(buyer, 100e6);
        vm.prank(buyer);
        usdc.approve(address(escrow), type(uint256).max);
    }

    // ---------- helpers ----------

    function _job(uint256 jobId) internal view returns (Escrow.Job memory j) {
        (
            j.buyer,
            j.seller,
            j.evaluator,
            j.amount,
            j.specHash,
            j.ciphertextHash,
            j.expiry,
            j.confirmDeadline,
            j.evalDeadline,
            j.finalDeadline,
            j.state
        ) = escrow.jobs(jobId);
    }

    function _fund() internal returns (uint256 jobId) {
        vm.prank(buyer);
        jobId = escrow.fund(seller, PRICE, uint64(block.timestamp + 1 days), SPEC, ENC_KEY);
    }

    function _submitted() internal returns (uint256 jobId) {
        jobId = _fund();
        vm.prank(seller);
        escrow.submit(jobId, CID, CT_HASH);
    }

    function _underEvaluation() internal returns (uint256 jobId) {
        jobId = _submitted();
        vm.prank(seller);
        escrow.requestEvaluation(jobId);
    }

    /// Every terminal path must leave the escrow empty and pay exactly one of buyer or seller.
    function _assertPaid(address to) internal view {
        assertEq(usdc.balanceOf(address(escrow)), 0, "escrow not empty");
        if (to == seller) {
            assertEq(usdc.balanceOf(seller), PRICE, "seller not paid");
            assertEq(usdc.balanceOf(buyer), 100e6 - PRICE, "buyer refunded too");
        } else {
            assertEq(usdc.balanceOf(seller), 0, "seller paid");
            assertEq(usdc.balanceOf(buyer), 100e6, "buyer not refunded");
        }
    }

    // ---------- fund ----------

    function test_fund_holdsTokensAndRecordsJob() public {
        uint64 expiry = uint64(block.timestamp + 1 days);
        vm.prank(buyer);
        uint256 jobId = escrow.fund(seller, PRICE, expiry, SPEC, ENC_KEY);

        assertEq(jobId, 1, "ids start at 1");
        assertEq(escrow.jobCount(), 1);
        assertEq(usdc.balanceOf(address(escrow)), PRICE);
        Escrow.Job memory job = _job(jobId);
        assertEq(job.buyer, buyer);
        assertEq(job.seller, seller);
        assertEq(job.evaluator, e1);
        assertEq(job.amount, PRICE);
        assertEq(job.specHash, SPEC);
        assertEq(job.expiry, expiry);
        assertEq(uint8(job.state), uint8(Escrow.State.Funded));
    }

    function test_fund_emitsJobFunded() public {
        uint64 expiry = uint64(block.timestamp + 1 days);
        vm.expectEmit(address(escrow));
        emit Escrow.JobFunded(1, buyer, seller, e1, PRICE, expiry, SPEC, ENC_KEY);
        vm.prank(buyer);
        escrow.fund(seller, PRICE, expiry, SPEC, ENC_KEY);
    }

    function test_fund_assignsEvaluatorsRoundRobin() public {
        assertEq(_job(_fund()).evaluator, e1);
        assertEq(_job(_fund()).evaluator, e2);
        assertEq(_job(_fund()).evaluator, e1);
    }

    function test_fund_skipsEvaluatorWhoIsAParty() public {
        vm.prank(gov);
        reg.remove(e2);
        vm.prank(gov);
        reg.add(seller); // registry now [e1, seller]
        _fund(); // takes e1
        assertEq(_job(_fund()).evaluator, e1, "seller must not judge own job");
    }

    function test_fund_revertsWithNoEligibleEvaluator() public {
        vm.startPrank(gov);
        reg.remove(e1);
        reg.remove(e2);
        vm.stopPrank();
        vm.prank(buyer);
        vm.expectRevert(Escrow.NoEligibleEvaluator.selector);
        escrow.fund(seller, PRICE, uint64(block.timestamp + 1 days), SPEC, ENC_KEY);
    }

    function test_fund_revertsOnZeroAmount() public {
        vm.prank(buyer);
        vm.expectRevert(Escrow.ZeroAmount.selector);
        escrow.fund(seller, 0, uint64(block.timestamp + 1 days), SPEC, ENC_KEY);
    }

    function test_fund_revertsOnPastExpiry() public {
        vm.prank(buyer);
        vm.expectRevert(Escrow.BadExpiry.selector);
        escrow.fund(seller, PRICE, uint64(block.timestamp), SPEC, ENC_KEY);
    }

    // ---------- submit ----------

    function test_submit_recordsDeliveryAndConfirmDeadline() public {
        uint256 jobId = _fund();
        uint64 deadline = uint64(block.timestamp + CONFIRM_WINDOW);
        vm.expectEmit(address(escrow));
        emit Escrow.JobSubmitted(jobId, CID, CT_HASH, deadline);
        vm.prank(seller);
        escrow.submit(jobId, CID, CT_HASH);

        Escrow.Job memory job = _job(jobId);
        assertEq(job.ciphertextHash, CT_HASH);
        assertEq(job.confirmDeadline, deadline);
        assertEq(uint8(job.state), uint8(Escrow.State.Submitted));
    }

    function test_submit_revertsForNonSeller() public {
        uint256 jobId = _fund();
        vm.prank(stranger);
        vm.expectRevert(Escrow.NotSeller.selector);
        escrow.submit(jobId, CID, CT_HASH);
    }

    function test_submit_revertsAfterExpiry() public {
        uint256 jobId = _fund();
        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(seller);
        vm.expectRevert(Escrow.DeadlinePassed.selector);
        escrow.submit(jobId, CID, CT_HASH);
    }

    function test_submit_revertsWhenAlreadySubmitted() public {
        uint256 jobId = _submitted();
        vm.prank(seller);
        vm.expectRevert(Escrow.WrongState.selector);
        escrow.submit(jobId, CID, CT_HASH);
    }

    // ---------- confirm ----------

    function test_confirm_paysSeller() public {
        uint256 jobId = _submitted();
        vm.expectEmit(address(escrow));
        emit Escrow.JobCompleted(jobId, buyer, bytes32(0));
        vm.prank(buyer);
        escrow.confirm(jobId);
        assertEq(uint8(_job(jobId).state), uint8(Escrow.State.Completed));
        _assertPaid(seller);
    }

    function test_confirm_revertsForNonBuyer() public {
        uint256 jobId = _submitted();
        vm.prank(seller);
        vm.expectRevert(Escrow.NotBuyer.selector);
        escrow.confirm(jobId);
    }

    function test_confirm_revertsBeforeSubmission() public {
        uint256 jobId = _fund();
        vm.prank(buyer);
        vm.expectRevert(Escrow.WrongState.selector);
        escrow.confirm(jobId);
    }

    // ---------- requestEvaluation ----------

    function test_requestEvaluation_setsDeadlines() public {
        uint256 jobId = _submitted();
        uint64 evalDeadline = uint64(block.timestamp + EVAL_WINDOW);
        uint64 finalDeadline = evalDeadline + TAKEOVER_WINDOW;
        vm.expectEmit(address(escrow));
        emit Escrow.EvaluationRequested(jobId, evalDeadline, finalDeadline);
        vm.prank(seller);
        escrow.requestEvaluation(jobId);

        Escrow.Job memory job = _job(jobId);
        assertEq(job.evalDeadline, evalDeadline);
        assertEq(job.finalDeadline, finalDeadline);
        assertEq(uint8(job.state), uint8(Escrow.State.UnderEvaluation));
    }

    function test_requestEvaluation_revertsForNonSeller() public {
        uint256 jobId = _submitted();
        vm.prank(buyer);
        vm.expectRevert(Escrow.NotSeller.selector);
        escrow.requestEvaluation(jobId);
    }

    function test_requestEvaluation_revertsAfterConfirmDeadline() public {
        uint256 jobId = _submitted();
        vm.warp(block.timestamp + CONFIRM_WINDOW + 1);
        vm.prank(seller);
        vm.expectRevert(Escrow.DeadlinePassed.selector);
        escrow.requestEvaluation(jobId);
    }

    // ---------- complete / reject ----------

    function test_complete_byAssignedEvaluatorPaysSeller() public {
        uint256 jobId = _underEvaluation();
        vm.expectEmit(address(escrow));
        emit Escrow.JobCompleted(jobId, e1, REASON);
        vm.prank(e1);
        escrow.complete(jobId, REASON);
        assertEq(uint8(_job(jobId).state), uint8(Escrow.State.Completed));
        _assertPaid(seller);
    }

    function test_reject_byAssignedEvaluatorRefundsBuyer() public {
        uint256 jobId = _underEvaluation();
        vm.expectEmit(address(escrow));
        emit Escrow.JobRejected(jobId, e1, REASON);
        vm.prank(e1);
        escrow.reject(jobId, REASON);
        assertEq(uint8(_job(jobId).state), uint8(Escrow.State.Rejected));
        _assertPaid(buyer);
    }

    function test_complete_revertsForOtherEvaluatorBeforeEvalDeadline() public {
        uint256 jobId = _underEvaluation();
        vm.prank(e2);
        vm.expectRevert(Escrow.NotEvaluator.selector);
        escrow.complete(jobId, REASON);
    }

    function test_complete_otherApprovedEvaluatorCanTakeOver() public {
        uint256 jobId = _underEvaluation();
        vm.warp(block.timestamp + EVAL_WINDOW + 1);
        vm.prank(e2);
        escrow.complete(jobId, REASON);
        _assertPaid(seller);
    }

    function test_complete_revertsForUnapprovedAfterEvalDeadline() public {
        uint256 jobId = _underEvaluation();
        vm.warp(block.timestamp + EVAL_WINDOW + 1);
        vm.prank(stranger);
        vm.expectRevert(Escrow.NotEvaluator.selector);
        escrow.complete(jobId, REASON);
    }

    function test_complete_revertsForRemovedAssignedEvaluator() public {
        uint256 jobId = _underEvaluation();
        vm.prank(gov);
        reg.remove(e1);
        vm.prank(e1);
        vm.expectRevert(Escrow.NotEvaluator.selector);
        escrow.complete(jobId, REASON);
    }

    function test_complete_partyCannotTakeOverEvenIfApproved() public {
        uint256 jobId = _underEvaluation();
        vm.prank(gov);
        reg.add(seller);
        vm.warp(block.timestamp + EVAL_WINDOW + 1);
        vm.prank(seller);
        vm.expectRevert(Escrow.NotEvaluator.selector);
        escrow.complete(jobId, REASON);
    }

    function test_complete_revertsAfterFinalDeadline() public {
        uint256 jobId = _underEvaluation();
        vm.warp(block.timestamp + EVAL_WINDOW + TAKEOVER_WINDOW + 1);
        vm.prank(e2);
        vm.expectRevert(Escrow.DeadlinePassed.selector);
        escrow.complete(jobId, REASON);
    }

    function test_reject_revertsWhenNotUnderEvaluation() public {
        uint256 jobId = _submitted();
        vm.prank(e1);
        vm.expectRevert(Escrow.WrongState.selector);
        escrow.reject(jobId, REASON);
    }

    // ---------- claimRefund ----------

    function test_claimRefund_afterExpiryWithoutSubmission() public {
        uint256 jobId = _fund();
        vm.warp(block.timestamp + 1 days + 1);
        vm.expectEmit(address(escrow));
        emit Escrow.JobRefunded(jobId, Escrow.RefundReason.Expiry);
        vm.prank(stranger);
        escrow.claimRefund(jobId);
        assertEq(uint8(_job(jobId).state), uint8(Escrow.State.Refunded));
        _assertPaid(buyer);
    }

    function test_claimRefund_revertsBeforeExpiry() public {
        uint256 jobId = _fund();
        vm.expectRevert(Escrow.TooEarly.selector);
        escrow.claimRefund(jobId);
    }

    function test_claimRefund_afterConfirmDeadlineWithoutEvaluation() public {
        uint256 jobId = _submitted();
        vm.warp(block.timestamp + CONFIRM_WINDOW + 1);
        vm.expectEmit(address(escrow));
        emit Escrow.JobRefunded(jobId, Escrow.RefundReason.NoConfirmation);
        escrow.claimRefund(jobId);
        _assertPaid(buyer);
    }

    function test_claimRefund_revertsBeforeConfirmDeadline() public {
        uint256 jobId = _submitted();
        vm.expectRevert(Escrow.TooEarly.selector);
        escrow.claimRefund(jobId);
    }

    /// TRD 3.5: a seller that requested evaluation can't lose to evaluator silence before finalDeadline.
    function test_claimRefund_revertsDuringTakeoverWindow() public {
        uint256 jobId = _underEvaluation();
        vm.warp(block.timestamp + EVAL_WINDOW + TAKEOVER_WINDOW);
        vm.expectRevert(Escrow.TooEarly.selector);
        escrow.claimRefund(jobId);
    }

    function test_claimRefund_afterFinalDeadline() public {
        uint256 jobId = _underEvaluation();
        vm.warp(block.timestamp + EVAL_WINDOW + TAKEOVER_WINDOW + 1);
        vm.expectEmit(address(escrow));
        emit Escrow.JobRefunded(jobId, Escrow.RefundReason.EvaluationTimeout);
        escrow.claimRefund(jobId);
        _assertPaid(buyer);
    }

    function test_claimRefund_revertsOnCompletedJob() public {
        uint256 jobId = _submitted();
        vm.prank(buyer);
        escrow.confirm(jobId);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(Escrow.WrongState.selector);
        escrow.claimRefund(jobId);
    }

    function test_actionsRevertOnUnknownJob() public {
        vm.prank(seller);
        vm.expectRevert(Escrow.WrongState.selector);
        escrow.submit(999, CID, CT_HASH);
    }
}
